import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { createTursoClient } from '../src/turso/client';
import { runMigrateCli } from '../src/turso/migrate-cli';

const REMOTE = { url: 'libsql://invented-db.invalid', authToken: 'invented-token' };

function fakeClients(t: TestContext) {
  const local = createTursoClient({ url: ':memory:', authToken: '' });
  t.mock.method(local, 'close', () => {});
  const create = t.mock.fn<typeof createTursoClient>(() => local);
  const lines: string[] = [];
  return { create, lines, log: (line: string) => lines.push(line) };
}

test('a local database is migrated and the versions are printed', async (t) => {
  const { create, lines, log } = fakeClients(t);
  const config = { url: ':memory:', authToken: '' };

  await runMigrateCli([], config, create, log);
  await runMigrateCli([], config, create, log);

  assert.deepEqual(lines, [
    'Database local: applied versions: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21',
    'Database local: applied versions: none, already up to date',
  ]);
});

test('a remote database is refused without --remote, before any client exists', async (t) => {
  const { create, lines, log } = fakeClients(t);

  await assert.rejects(runMigrateCli([], REMOTE, create, log), /Pass --remote/);

  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(lines, []);
});

test('with --remote the host is printed and the token is not', async (t) => {
  const { create, lines, log } = fakeClients(t);

  await runMigrateCli(['--remote'], REMOTE, create, log);

  assert.deepEqual(create.mock.calls[0].arguments, [REMOTE]);
  assert.deepEqual(lines, ['Database invented-db.invalid: applied versions: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21']);
});