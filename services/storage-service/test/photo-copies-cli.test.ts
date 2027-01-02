import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONFIG } from '../src/config';
import { runPhotoCopiesCli } from '../src/photo-copies-cli';
import { createTursoClient } from '../src/turso/client';
import { TursoCopyStore } from '../src/turso/copy-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoHomeStore } from '../src/turso/home-store';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoPhotoStore } from '../src/turso/photo-store';
import { TursoPermissionStore } from '../src/turso/permission-store';
import { normalizeListings } from '../src/services/listing-normalizer';
import { photoCopyDates, photoDates, permittedDates } from '../src/permissions/permitted-dates';

const TURSO = { url: ':memory:', authToken: '' };
const ONE = 'one.example.test';
const NOW = new Date('2026-06-10T12:00:00.000Z');
const TODAY = NOW.toISOString().slice(0, 10);

test('status prints per-site counts and space without any address, key or copy_id', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'copies-cli-'));
  const recordsPath = join(folder, 'permissions.json');
  const client = createTursoClient(TURSO);
  t.after(() => {
    client.close();
    rmSync(folder, { recursive: true });
  });
  await migrate(client, MIGRATIONS);

  const records = [{ source: ONE, collect: ['/rentals'], startDate: '2026-06-01', endDate: '2026-06-30', photos: true, photoCopies: true }];
  const search = `https://${ONE}/rentals`;
  writeFileSync(recordsPath, JSON.stringify(records));
  await new TursoPermissionStore(client).replace(
    permittedDates(records, [search]),
    photoDates(records, [search]),
    photoCopyDates(records, [search]),
  );

  const advert = { listingId: 'h1', operation: 'rent', domain: ONE, url: `https://${ONE}/h1`, propertyType: 'apartment', rentalUnit: 'whole_home', price: { amount: 1500, currency: 'PEN' } };
  await new TursoHomeStore(client).saveListings(normalizeListings([advert]).listings, NOW);
  await new TursoCollectionStore(client, CONFIG.collections).recordPage(
    { search, startedAt: NOW.toISOString(), page: 1, pages: 1 },
    { problem: null, listings: [[ONE, 'h1', 'rent']], unread: [], hasNextPage: false },
    NOW,
    { hasNextPages: false, isRefused: false },
  );
  await new TursoPhotoStore(client).save(
    [
      {
        listing: [ONE, 'h1', 'rent'],
        photos: [
          { key: 'secret-key-copied', url: 'https://photos.example.test/secret-copied.jpg' },
          { key: 'secret-key-waiting', url: 'https://photos.example.test/secret-waiting.jpg' },
          { key: 'secret-key-leftout', url: 'https://photos.example.test/secret-leftout.jpg' },
        ],
      },
    ],
    NOW,
    () => true,
  );
  const store = new TursoCopyStore(client);
  await store.startCopy('abcdef0123456789abcdef0123456789', { site: ONE, key: 'secret-key-copied' }, 2500, NOW);
  await store.finishCopy('abcdef0123456789abcdef0123456789', { site: ONE, key: 'secret-key-copied' }, 'plain', NOW);
  await store.finishBatch(ONE, TODAY, 'passed', new Date('2026-06-09T12:00:00.000Z'));
  await client.execute({
    sql: "INSERT INTO photo_copy_failures (domain, photo_key, tries, reason, next_try_at) VALUES (?, ?, 3, 'status 404', ?)",
    args: [ONE, 'secret-key-leftout', NOW.toISOString()],
  });

  const lines: string[] = [];
  await runPhotoCopiesCli(['status'], TURSO, {
    recordsPath,
    rules: { ...CONFIG.photoCopies, checkedUntil: '2026-06-10T00:00:00.000Z' },
    now: () => NOW,
    openStore: () => ({ store, close: () => {} }),
    log: (line) => lines.push(line),
  });

  assert.deepEqual(lines, [
    'Photo copies: 2.5 KB stored',
    `${ONE}  state=running  batch=passed  copied=1  waiting=1  leftOut=1  deleting=0  space=2.5 KB`,
  ]);
  const output = lines.join('\n');
  assert.doesNotMatch(output, /secret|https:\/\/|abcdef0123456789/);
});

test('start resumes a stopped passed site and resets a failed batch without dropping today downloads', async (t) => {
  const client = createTursoClient(TURSO);
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const store = new TursoCopyStore(client);
  const options = { recordsPath: '', rules: CONFIG.photoCopies, now: () => NOW, openStore: () => ({ store, close: () => {} }) };

  await store.recordDownload(ONE, TODAY);
  await store.finishBatch(ONE, TODAY, 'passed', NOW);
  await store.stopSite(ONE, TODAY);
  const resumedLines: string[] = [];
  await runPhotoCopiesCli(['start', ONE], TURSO, { ...options, log: (line) => resumedLines.push(line) });
  assert.deepEqual(resumedLines, [`Started ${ONE}: copying will resume at the next pass.`]);
  const resumed = (await store.snapshot(TODAY)).sites[0];
  assert.equal(resumed.state, 'running');
  assert.equal(resumed.batchResult, 'passed');
  assert.equal(resumed.downloads, 1);

  await store.finishBatch(ONE, TODAY, 'failed', NOW, new Date(NOW.getTime() + 86_400_000));
  const resetLines: string[] = [];
  await runPhotoCopiesCli(['start', ONE], TURSO, { ...options, log: (line) => resetLines.push(line) });
  assert.deepEqual(resetLines, [`Started ${ONE}: its batch will run again at the next pass.`]);
  const reset = (await store.snapshot(TODAY)).sites[0];
  assert.equal(reset.state, 'running');
  assert.equal(reset.batchDoneAt, null);
  assert.equal(reset.batchResult, null);
  assert.equal(reset.downloads, 1);

  await assert.rejects(runPhotoCopiesCli(['start', 'unknown.example.test'], TURSO, options), /Unknown site/);
});

test('invalid arguments are refused before opening the database', async (t) => {
  const openStore = t.mock.fn(() => {
    throw new Error('should not open');
  });
  const options = { recordsPath: '', rules: CONFIG.photoCopies, openStore };

  await assert.rejects(runPhotoCopiesCli([], TURSO, options), /Usage/);
  await assert.rejects(runPhotoCopiesCli(['start'], TURSO, options), /Usage/);
  await assert.rejects(runPhotoCopiesCli(['status', ONE], TURSO, options), /Usage/);
  assert.equal(openStore.mock.callCount(), 0);
});
