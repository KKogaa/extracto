import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPermissionStore } from '../src/turso/permission-store';

const search = (name: string) => `https://one.example.test/${name}`;
const range = (name: string, startsOn = '2026-01-01', endsOn = '2026-12-31') => ({
  search: search(name),
  startsOn,
  endsOn,
});

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const collect = (name: string, startedAt: string) =>
    client.execute({
      sql: "INSERT INTO collections (search, started_at, pages, state) VALUES (?, ?, 1, 'open')",
      args: [search(name), startedAt],
    });
  return { store: new TursoPermissionStore(client), collect };
}

const today = () => new Date().toISOString().slice(0, 10);

test('an empty database has no searches and no dates', async (t) => {
  const { store } = await setUp(t);

  assert.deepEqual(await store.read(), { searches: [], dates: [], photoDates: [], copyDates: [], cacheDirty: false, today: today() });
});

test('each search with a collection is known once', async (t) => {
  const { store, collect } = await setUp(t);
  await collect('b', '2026-01-01');
  await collect('b', '2026-01-02');
  await collect('a', '2026-01-01');
  await collect('c', '2026-01-03');

  assert.deepEqual((await store.read()).searches, [search('a'), search('b'), search('c')]);
});

test('replacing the dates leaves only the new ones', async (t) => {
  const { store } = await setUp(t);
  await store.replace([range('a'), range('b')], [range('a')], [range('a')]);
  await store.replace([range('b'), range('b', '2027-01-01', '2027-06-30')], [range('b')], [range('b')]);
  assert.deepEqual((await store.read()).dates, [range('b'), range('b', '2027-01-01', '2027-06-30')]);
  assert.deepEqual((await store.read()).photoDates, [range('b')]);
  assert.deepEqual((await store.read()).copyDates, [range('b')]);

  await store.replace([], [], []);
  assert.deepEqual(await store.read(), { searches: [], dates: [], photoDates: [], copyDates: [], cacheDirty: false, today: today() });
});

test('a replacement that fails keeps the dates there were', async (t) => {
  const { store } = await setUp(t);
  await store.replace([range('a')], [range('a')], [range('a')]);

  await assert.rejects(store.replace([range('c', 'not a day')], [], []), /CHECK constraint failed/);
  await assert.rejects(store.replace([range('b')], [range('c', 'not a day')], []), /CHECK constraint failed/);
  await assert.rejects(store.replace([range('b')], [], [range('c', 'not a day')]), /CHECK constraint failed/);

  assert.deepEqual(await store.read(), {
    searches: [],
    dates: [range('a')],
    photoDates: [range('a')],
    copyDates: [range('a')],
    cacheDirty: false,
    today: today(),
  });
});