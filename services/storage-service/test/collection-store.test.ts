import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { normalizeListings } from '../src/services/listing-normalizer';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore, type PageReading } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import type { ListingKey } from '../src/types/real-estate.types';

const COLLECTION_SETTINGS = {
  abandonedAfterMs: 24 * 60 * 60 * 1000,
  minFailedInARow: 2,
  confirmedNextLinkHosts: ['urbania.pe'],
};
const LEGACY_RUN = { hasNextPages: false, isRefused: false };
const SEQUENTIAL_RUN = { hasNextPages: true, isRefused: false };
const SEARCH = 'https://one.example.test/search';
const OTHER_SEARCH = 'https://one.example.test/other-search';
const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 0, day, hour));
const key = (id: string): ListingKey => ['one.example.test', id, 'rent'];
const saleKey = (id: string): ListingKey => ['one.example.test', id, 'sale'];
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
  const collections = new TursoCollectionStore(client, COLLECTION_SETTINGS);

  const save = (ids: string[], day: number, operation = 'rent') => {
    const adverts = ids.map((listingId) => ({
      listingId,
      operation,
      domain: 'one.example.test',
      url: `https://one.example.test/${listingId}`,
      price: { amount: operation === 'sale' ? 150000 : 1500, currency: 'PEN' },
    }));
    return homes.saveListings(normalizeListings(adverts).listings, at(day, 1));
  };
  const record = (
    search: string,
    day: number,
    page: number,
    pages: number,
    read: PageReading,
    run = LEGACY_RUN,
  ) => collections.recordPage({ search, startedAt: at(day).toISOString(), page, pages }, read, at(day, 1), run);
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
  return { collections, homes, save, record, run, runToTheCap, collect, rows, active, states };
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

test('a sequential run ending at page 4 of 10 closes as complete with counts and delists once', async (t) => {
  const { collections, save, record, active, rows } = await setUp(t);
  await save(['a', 'b'], 1);
  for (const day of [1, 2, 3]) {
    const ids = day === 1 ? ['a', 'b'] : ['b'];
    if (day > 1) await save(ids, day);
    assert.equal(await record(SEARCH, day, 1, 10, reading(ids, { hasNextPage: true }), SEQUENTIAL_RUN), true);
    assert.equal(await record(SEARCH, day, 2, 10, reading([`p2-${day}`], { hasNextPage: true }), SEQUENTIAL_RUN), true);
    assert.equal(await record(SEARCH, day, 3, 10, reading([`p3-${day}`], { hasNextPage: false }), SEQUENTIAL_RUN), true);
    assert.equal(await record(SEARCH, day, 4, 10, reading([], { hasNextPage: false }), SEQUENTIAL_RUN), false);
  }
  assert.deepEqual(await active(), ['a', 'b']);

  await save(['b'], 4);
  await record(SEARCH, 4, 1, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN);
  await record(SEARCH, 4, 2, 10, reading(['p2-4'], { hasNextPage: true }), SEQUENTIAL_RUN);
  await record(SEARCH, 4, 3, 10, reading(['p3-4'], { hasNextPage: false }), SEQUENTIAL_RUN);
  assert.equal(await record(SEARCH, 4, 4, 10, reading([], { hasNextPage: false }), SEQUENTIAL_RUN), false);

  assert.deepEqual(
    await rows(
      'SELECT state, reason, pages_expected, pages_failed, pages_missing FROM collections ORDER BY started_at',
    ),
    Array(4).fill(['complete', null, 4, 0, 0]),
  );
  assert.deepEqual(await rows('SELECT COUNT(*) FROM collection_pages'), [[0]]);
  assert.equal(await record(SEARCH, 4, 4, 10, reading([], { hasNextPage: false }), SEQUENTIAL_RUN), false);
  assert.equal((await active()).includes('a'), false);
  assert.equal(await collections.closeAbandoned(at(5)), 0);
});

test('sequential runs stop too early as incomplete, and interleaved searches stay independent', async (t) => {
  const { record, rows } = await setUp(t);

  assert.equal(await record(SEARCH, 1, 1, 10, reading(['a'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(OTHER_SEARCH, 1, 1, 10, reading(['x'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(SEARCH, 1, 2, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(SEARCH, 1, 3, 10, reading([], { hasNextPage: false }), SEQUENTIAL_RUN), false);
  assert.equal(
    await record(OTHER_SEARCH, 1, 2, 10, reading(['x'], { problem: 'page 2 ended at page 1' }), SEQUENTIAL_RUN),
    false,
  );

  assert.deepEqual(
    await rows('SELECT search, state, reason, pages_expected, pages_failed, pages_missing FROM collections ORDER BY search'),
    [
      [OTHER_SEARCH, 'incomplete', 'page 2: page 2 ended at page 1', 2, 1, 0],
      [SEARCH, 'incomplete', 'page 3 shows no new listings', 3, 1, 0],
    ],
  );
});

test('re-recording page 2 after page 3 returns false and leaves the run open', async (t) => {
  const { record, states } = await setUp(t);

  assert.equal(await record(SEARCH, 1, 1, 10, reading(['a'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(SEARCH, 1, 2, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(SEARCH, 1, 3, 10, reading(['c'], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  assert.equal(await record(SEARCH, 1, 2, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN), false);
  assert.deepEqual(await states(), [['open', null]]);
});

test('a sequential run reaching page 10 stops as incomplete when page 10 has no nextPages', async (t) => {
  const { record, rows } = await setUp(t);

  for (let page = 1; page <= 9; page += 1) {
    assert.equal(await record(SEARCH, 1, page, 10, reading([`p${page}`], { hasNextPage: true }), SEQUENTIAL_RUN), true);
  }
  assert.equal(await record(SEARCH, 1, 10, 10, reading(['p10'], { hasNextPage: false }), LEGACY_RUN), false);

  assert.deepEqual(
    await rows('SELECT state, reason, pages_expected, pages_failed, pages_missing FROM collections'),
    [['incomplete', 'the run stops at page 10, so the search may have more', 10, 0, 0]],
  );
});

test('closeUnaccepted marks the run incomplete with one missing page', async (t) => {
  const { collections, record, rows } = await setUp(t);
  await record(SEARCH, 1, 1, 10, reading(['a'], { hasNextPage: true }), SEQUENTIAL_RUN);

  await collections.closeUnaccepted(
    { search: SEARCH, startedAt: at(1).toISOString(), page: 1, pages: 10 },
    'page 2 was not accepted: blocked',
  );

  assert.deepEqual(
    await rows('SELECT state, reason, pages_expected, pages_failed, pages_missing FROM collections'),
    [['incomplete', 'page 2 was not accepted: blocked', 2, 0, 1]],
  );
  assert.deepEqual(await rows('SELECT COUNT(*) FROM collection_pages'), [[0]]);
});

test('closeAbandoned closes only runs older than 24 hours and never delists', async (t) => {
  const { collections, collect, record, active, rows } = await setUp(t);
  await collect(1, ['a', 'b']);
  await record(SEARCH, 2, 1, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN);
  await record(SEARCH, 3, 1, 10, reading(['b'], { hasNextPage: true }), SEQUENTIAL_RUN);
  await record(OTHER_SEARCH, 1, 1, 10, reading([], { problem: 'timeout' }), SEQUENTIAL_RUN);

  const closed = await collections.closeAbandoned(at(3, 1));

  assert.equal(closed, 2);
  assert.deepEqual(await active(), ['a', 'b']);
  assert.deepEqual(
    await rows('SELECT search, started_at, state, reason, pages_expected, pages_failed, pages_missing FROM collections ORDER BY started_at, search'),
    [
      [OTHER_SEARCH, at(1).toISOString(), 'incomplete', 'the run did not finish within 24 hours; last page recorded: 1', 2, 1, 1],
      [SEARCH, at(1).toISOString(), 'complete', null, 3, 0, 0],
      [SEARCH, at(2).toISOString(), 'incomplete', 'the run did not finish within 24 hours; last page recorded: 1', 2, 0, 1],
      [SEARCH, at(3).toISOString(), 'open', null, null, null, null],
    ],
  );
  assert.deepEqual(await rows('SELECT search, page FROM collection_pages'), [[SEARCH, 1]]);
});

test('the photo counts of a page are kept once per page, also after its collection has closed', async (t) => {
  const { collections, collect, rows } = await setUp(t);
  await collect(1, ['a']);
  const page = (number: number) => ({ search: SEARCH, startedAt: at(1).toISOString(), page: number, pages: 3 });
  const counts = { allowed: true as const, listings: 1, listingsWithPhotos: 1, kept: 4, dropped: [] };

  await collections.recordPhotoCounts(page(1), counts);
  await collections.recordPhotoCounts(page(2), { allowed: false });
  await collections.recordPhotoCounts(page(1), { ...counts, kept: 5 });

  const [[kept]] = await rows('SELECT photo_counts FROM collections');
  assert.deepEqual(JSON.parse(String(kept)), { 1: { ...counts, kept: 5 }, 2: { allowed: false } });
});

test('when only the sale offer of an advert disappears, its rental stays active', async (t) => {
  const { save, run, collect, rows } = await setUp(t);
  const active = () =>
    rows('SELECT operation, advert_id FROM home_sources JOIN homes USING (home_id) WHERE home_sources.active = 1 ORDER BY 1, 2');
  await collect(1, ['a', 'b']);
  await save(['a', 'b'], 1, 'sale');
  await run(OTHER_SEARCH, 1, reading([], { listings: [saleKey('a'), saleKey('b')] }));

  for (const day of [2, 3, 4]) {
    await collect(day, ['a', 'b']);
    await save(['b'], day, 'sale');
    await run(OTHER_SEARCH, day, reading([], { listings: [saleKey('b')] }));
  }

  assert.deepEqual(await active(), [['rent', 'a'], ['rent', 'b'], ['sale', 'b']]);
});

test('an unreadable sale card keeps only the sale offer of its advert active', async (t) => {
  const { save, run, rows } = await setUp(t);
  await save(['a'], 1);
  await save(['a'], 1, 'sale');

  await run(SEARCH, 2, reading([], { listings: [saleKey('a')], unread: [saleKey('a')] }));

  assert.deepEqual(
    await rows('SELECT operation, home_sources.last_seen_at FROM home_sources JOIN homes USING (home_id) ORDER BY 1'),
    [['rent', at(1, 1).toISOString()], ['sale', at(2, 1).toISOString()]],
  );
});

test('an unreadable card that states no operation keeps active the offer its own search has shown', async (t) => {
  const { save, run, collect, rows } = await setUp(t);
  await collect(1, ['a', 'b']);
  await save(['a'], 1, 'sale');
  await run(OTHER_SEARCH, 1, reading([], { listings: [saleKey('a')] }));
  const unclear: ListingKey = ['one.example.test', 'a', 'other'];

  for (const day of [2, 3, 4]) {
    await save(['b'], day);
    await run(SEARCH, day, reading(['b'], { listings: [key('b'), unclear], unread: [unclear] }));
    await run(OTHER_SEARCH, day, reading([], { listings: [saleKey('c')] }));
  }

  assert.deepEqual(
    await rows('SELECT operation, advert_id FROM home_sources JOIN homes USING (home_id) WHERE home_sources.active = 1 ORDER BY 2'),
    [['rent', 'a'], ['rent', 'b']],
  );
});
