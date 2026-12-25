import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { normalizeListings } from '../src/services/listing-normalizer';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore, type PageReading } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import type { ListingKey } from '../src/types/real-estate.types';

const SEARCH = 'https://one.example.test/search';
const OTHER_SEARCH = 'https://one.example.test/other-search';
const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 0, day, hour));
const key = (id: string): ListingKey => ['one.example.test', id];
const reading = (ids: string[], facts: Partial<PageReading> = {}): PageReading => ({
  problem: null,
  listings: ids.map(key),
  unread: [],
  hasNextPage: false,
  ...facts,
});

async function setUp(t: TestContext) {
  t.mock.method(console, 'log', () => {});
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const homes = new TursoHomeStore(client);
  const collections = new TursoCollectionStore(client);

  const save = (ids: string[], day: number) => {
    const adverts = ids.map((listingId) => ({
      listingId,
      domain: 'one.example.test',
      url: `https://one.example.test/${listingId}`,
      price: { amount: 1500, currency: 'PEN' },
    }));
    return homes.saveListings(normalizeListings(adverts).listings, at(day, 1));
  };
  const record = (search: string, day: number, page: number, pages: number, read: PageReading) =>
    collections.recordPage({ search, startedAt: at(day).toISOString(), page, pages }, read, at(day, 1));
  const run = async (search: string, day: number, read: PageReading) => {
    await record(search, day, 1, 3, { ...read, hasNextPage: true });
    await record(search, day, 2, 3, reading(['on the last page']));
    await record(search, day, 3, 3, reading([]));
  };
  const runToTheCap = async (search: string, day: number, read: PageReading) => {
    await record(search, day, 1, 2, { ...read, hasNextPage: true });
    await record(search, day, 2, 2, reading(['on the last page']));
  };
  const collect = async (day: number, ids: string[], search = SEARCH) => {
    await save(ids, day);
    await run(search, day, reading(ids));
  };
  const rows = async (sql: string) => (await client.execute(sql)).rows.map((row) => Object.values({ ...row }));
  const active = async () => (await rows('SELECT listing_id FROM home_sources WHERE active = 1 ORDER BY 1')).flat();
  const states = () => rows('SELECT state, reason FROM collections ORDER BY search, started_at');
  return { homes, save, record, run, runToTheCap, collect, rows, active, states };
}

test('a listing is inactive when the third complete collection in a row without it ends', async (t) => {
  const { homes, collect, active, rows } = await setUp(t);
  await collect(1, ['a', 'b']);
  await collect(2, ['b']);
  await collect(3, ['b']);
  assert.deepEqual(await active(), ['a', 'b']);

  await collect(4, ['b']);

  assert.deepEqual(await active(), ['b']);
  assert.deepEqual(await homes.getStats(), { activeHomes: 1, delistedHomes: 1 });
  assert.deepEqual(await rows('SELECT COUNT(*) FROM collection_pages'), [[0]]);
});

test('an incomplete collection marks nothing inactive, and neither counts nor resets the misses', async (t) => {
  const { collect, record, active, states } = await setUp(t);
  await collect(1, ['a', 'b']);
  await collect(2, ['b']);

  await record(SEARCH, 3, 1, 1, reading([], { problem: 'HTTP status 403' }));
  await record(SEARCH, 4, 1, 1, reading(['b'], { hasNextPage: true }));
  await collect(5, ['b']);
  assert.deepEqual(await active(), ['a', 'b']);

  await collect(6, ['b']);
  assert.deepEqual(await active(), ['b']);
  assert.deepEqual((await states()).slice(2, 4), [
    ['incomplete', 'page 1: HTTP status 403'],
    ['incomplete', 'page 1 links to a next page'],
  ]);
});

test('a collection is judged only when its last page arrives, in any order', async (t) => {
  const { record, rows, states } = await setUp(t);

  await record(SEARCH, 1, 3, 3, reading([]));
  await record(SEARCH, 1, 2, 3, reading(['b']));
  assert.deepEqual(await states(), [['open', null]]);
  assert.deepEqual(await rows('SELECT page FROM collection_pages ORDER BY page'), [[2], [3]]);

  await record(SEARCH, 1, 1, 3, reading(['a'], { hasNextPage: true }));
  assert.deepEqual(await states(), [['complete', null]]);
});

test('a collection that never gets all its pages stays open and marks nothing inactive', async (t) => {
  const { collect, record, active, states } = await setUp(t);
  await collect(1, ['a', 'b']);

  for (const day of [2, 3, 4]) await record(SEARCH, day, 1, 2, reading(['b'], { hasNextPage: true }));

  assert.deepEqual(await active(), ['a', 'b']);
  assert.deepEqual((await states()).slice(1), Array(3).fill(['open', null]));
});

test('the pages of a collection that stayed open are deleted when a later one ends', async (t) => {
  const { collect, record, rows } = await setUp(t);
  await record(SEARCH, 1, 1, 2, reading(['a'], { hasNextPage: true }));
  await record(OTHER_SEARCH, 1, 1, 2, reading(['a'], { hasNextPage: true }));

  await collect(2, ['a']);

  assert.deepEqual(await rows('SELECT search FROM collection_pages'), [[OTHER_SEARCH]]);
});

test('a sighting starts the count again', async (t) => {
  const { collect, active } = await setUp(t);
  await collect(1, ['a', 'b']);
  await collect(2, ['b']);
  await collect(3, ['b']);
  await collect(4, ['a', 'b']);
  await collect(5, ['b']);
  await collect(6, ['b']);
  assert.deepEqual(await active(), ['a', 'b']);

  await collect(7, ['b']);

  assert.deepEqual(await active(), ['b']);
});

test('an advert that is listed but unreadable stays active', async (t) => {
  const { save, collect, run, active } = await setUp(t);
  await collect(1, ['a', 'b']);

  for (const day of [2, 3, 4]) {
    await save(['b'], day);
    await run(SEARCH, day, reading(['b', 'a'], { unread: [key('a')] }));
  }

  assert.deepEqual(await active(), ['a', 'b']);
});

test('the collections of one search leave the listings of another alone', async (t) => {
  const { collect, active } = await setUp(t);
  await collect(1, ['a']);

  for (const day of [2, 3, 4, 5]) await collect(day, ['b'], OTHER_SEARCH);

  assert.deepEqual(await active(), ['a', 'b']);
});

test('a listing still found by another search stays active', async (t) => {
  const { collect, active } = await setUp(t);
  await collect(1, ['a', 'b']);

  for (const day of [2, 3, 4]) {
    await collect(day, ['a'], OTHER_SEARCH);
    await collect(day, ['b']);
  }

  assert.deepEqual(await active(), ['a', 'b']);
});

test('runs that stop at the page cap mark nothing inactive', async (t) => {
  const { collect, runToTheCap, active, states } = await setUp(t);
  await collect(1, ['a', 'b']);

  for (const day of [2, 3, 4, 5]) await runToTheCap(SEARCH, day, reading(['b']));

  assert.deepEqual(await active(), ['a', 'b']);
  assert.deepEqual((await states()).at(-1), ['incomplete', 'the run stops at page 2, so the search may have more']);
});

test('a listing that a capped search also found stays active until that search is read to its end', async (t) => {
  const { collect, runToTheCap, active } = await setUp(t);
  await collect(1, ['a', 'b']);
  await runToTheCap(OTHER_SEARCH, 1, reading(['a']));

  for (const day of [2, 3, 4, 5]) {
    await runToTheCap(OTHER_SEARCH, day, reading(['b']));
    await collect(day, ['b']);
  }
  assert.deepEqual(await active(), ['a', 'b']);

  for (const day of [6, 7, 8]) {
    await collect(day, ['b'], OTHER_SEARCH);
    await collect(day, ['b']);
  }
  assert.deepEqual(await active(), ['b']);
});

test('recording a page again changes nothing', async (t) => {
  const { collect, record, rows } = await setUp(t);
  for (const day of [1, 2, 3]) await collect(day, day === 1 ? ['a', 'b'] : ['b']);
  const everything = async () => [
    await rows('SELECT * FROM collections'),
    await rows('SELECT * FROM collection_pages'),
    await rows('SELECT * FROM home_source_searches'),
    await rows('SELECT * FROM home_sources'),
  ];
  const before = await everything();

  await record(SEARCH, 3, 1, 3, reading(['b']));
  await record(SEARCH, 3, 1, 3, reading([], { problem: 'invented failure' }));

  assert.deepEqual(await everything(), before);
});
