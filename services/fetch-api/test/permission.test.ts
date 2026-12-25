import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { permissionRefusal } from '../src/permissions/permission-records';

const directory = mkdtempSync(join(tmpdir(), 'permissions-'));
const recordsPath = join(directory, 'permissions.json');
const record = { source: 'listings.example.com', collect: ['/rentals'], startDate: '2000-01-01', endDate: '2999-12-31' };
const permitted = 'https://listings.example.com/rentals/1';

const save = (records: unknown) => writeFileSync(recordsPath, JSON.stringify(records));
const refusal = (url: string) => permissionRefusal(recordsPath, [url]);

after(() => rmSync(directory, { recursive: true, force: true }));

test('permits only what a current record covers', () => {
  save([record]);

  assert.equal(refusal(permitted), undefined);
  assert.equal(refusal('https://listings.example.com/rentals'), undefined);
  assert.equal(refusal('https://listings.example.com/rentals-old'), 'Permission for listings.example.com does not cover /rentals-old');
  assert.equal(refusal('https://listings.example.com/rentals/../sales'), 'Permission for listings.example.com does not cover /sales');
  assert.equal(refusal('https://other.example.com/rentals'), 'No permission record for other.example.com');
  assert.match(refusal('file:///etc/hosts')!, /Only http and https/);
});

test('refuses expired, withdrawn and not yet started records', () => {
  save([{ ...record, endDate: '2000-12-31' }]);
  assert.equal(refusal(permitted), 'Permission for listings.example.com ended on 2000-12-31');

  save([{ ...record, withdrawnDate: '2000-06-01' }]);
  assert.equal(refusal(permitted), 'Permission for listings.example.com was withdrawn on 2000-06-01');

  save([{ ...record, startDate: '2999-01-01' }]);
  assert.equal(refusal(permitted), 'Permission for listings.example.com starts on 2999-01-01');
});

test('refuses everything when the records cannot be trusted', () => {
  const unavailable = /Permission records unavailable/;
  assert.match(permissionRefusal('', [permitted])!, unavailable);
  assert.match(permissionRefusal(join(directory, 'missing.json'), [permitted])!, unavailable);

  writeFileSync(recordsPath, 'not json');
  assert.match(refusal(permitted)!, unavailable);

  const invalid = [
    { ...record, endDate: undefined },
    { ...record, endDate: '2999-02-30' },
    { ...record, withdrawnDat: '2000-01-01' },
    { ...record, source: 'https://listings.example.com' },
    { ...record, collect: [] },
  ];
  invalid.forEach((broken) => {
    save([record, broken]);
    assert.match(refusal(permitted)!, unavailable, JSON.stringify(broken));
  });
});

let api: ReturnType<typeof spawn>;
let origin: string;

before(async () => {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as { port: number };
  probe.close();
  origin = `http://127.0.0.1:${port}`;

  api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    env: { ...process.env, PORT: String(port), REDIS_PORT: '1', PERMISSION_RECORDS_PATH: recordsPath },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise<void>((resolve) => {
    api.stdout!.on('data', (chunk) => String(chunk).includes('Server listening on port') && resolve());
  });
});

after(() => api.kill('SIGKILL'));

test('rejects a submitted job with the reason, including a navigate action', async () => {
  save([record]);
  const submit = async (body: object) => {
    const response = await fetch(`${origin}/fetch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return [response.status, await response.json()];
  };

  assert.deepEqual(await submit({ url: 'https://other.example.com/' }), [
    403,
    { error: 'No permission record for other.example.com' },
  ]);
  assert.deepEqual(await submit({ url: 'https://other.example.com/', actions: null }), [
    403,
    { error: 'No permission record for other.example.com' },
  ]);
  assert.deepEqual(
    await submit({ url: permitted, actions: [{ type: 'navigate', url: 'https://other.example.com/' }] }),
    [403, { error: 'No permission record for other.example.com' }],
  );

  const collection = { search: 'https://other.example.com/', startedAt: '2026-01-02T03:04:05.000Z', page: 1, pages: 1 };
  assert.deepEqual(await submit({ url: 'https://other.example.com/', collection }), [
    403,
    { error: 'No permission record for other.example.com' },
  ]);
  assert.deepEqual(await submit({ url: permitted, collection: { ...collection, search: permitted, pages: 0 } }), [
    400,
    { error: 'Invalid collection', details: ['pages must be an integer of 1 or more'] },
  ]);
});
