import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoRunStore } from '../src/turso/run-store';

const SITE = 'one.example.test';
const STARTED = '2026-01-02T00:00:00.000Z';
const LATER = '2026-01-02T01:00:00.000Z';
const END = '2026-01-02T06:00:00.000Z';
const BEFORE = '2026-01-01T00:00:00.000Z';

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return { client, store: new TursoRunStore(client) };
}

test('an open district counts its recorded pages and one missing', async (t) => {
  const { client, store } = await setUp(t);
  await client.batch(
    [
      `INSERT INTO collections (search, started_at, pages, state) VALUES ('open', '${STARTED}', 10, 'open')`,
      `INSERT INTO collection_pages VALUES ('open', '${STARTED}', 1, NULL, '[]', 1)`,
      `INSERT INTO collection_pages VALUES ('open', '${STARTED}', 2, 'invented problem', '[]', 0)`,
      `INSERT INTO collections (search, started_at, pages, state) VALUES ('old', '${STARTED}', 10, 'complete')`,
    ],
    'write',
  );

  const districts = await store.districtsStartedSince(STARTED);

  assert.deepEqual(
    districts.map(({ search, open, pages }) => ({ search, open, pages })),
    [
      { search: 'old', open: false, pages: null },
      { search: 'open', open: true, pages: { expected: 3, failed: 1, missing: 1 } },
    ],
  );
});

test('new homes are those the site showed first, during the run', async (t) => {
  const { client, store } = await setUp(t);
  const home = (id: string, firstSeen: string) =>
    `INSERT INTO homes (home_id, operation, property_type, rental_unit, active, first_seen_at, last_seen_at)
      VALUES ('${id}', 'rent', 'apartment', 'whole_home', 1, '${firstSeen}', '${LATER}')`;
  const link = (id: string, domain: string, firstSeen: string) =>
    `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
      VALUES ('${domain}', '${id}', '${id}', 'https://${domain}/${id}', 1, '${firstSeen}', '${LATER}')`;
  await client.batch(
    [
      home('new', LATER),
      link('new', SITE, LATER),
      home('known', BEFORE),
      link('known', SITE, LATER),
      home('elsewhere', LATER),
      link('elsewhere', 'two.example.test', LATER),
    ],
    'write',
  );

  assert.deepEqual(await store.countHomes(SITE, STARTED, END), { listingsSaved: 2, newHomes: 1 });
});

test('a summary is kept once, and its alert stays until it is marked sent', async (t) => {
  const { store } = await setUp(t);
  const summary = {
    site: SITE,
    startedAt: STARTED,
    pages: { expected: 4, read: 1, failed: 3, missing: 0 },
    listingsSaved: 2,
    newHomes: 1,
  };
  const flags = [{ kind: 'mostly_failed' as const, reason: 'the page timed out' }];

  await store.save(summary, flags);
  await store.save({ ...summary, newHomes: 99 }, []);

  assert.deepEqual(await store.unsentAlerts(), [{ ...summary, flags }]);
  assert.deepEqual(await store.newHomesBefore(SITE, END), [1]);
  assert.deepEqual(await store.summarizedSince(STARTED), [{ site: SITE, startedAt: STARTED }]);
  await store.markSent(summary, new Date(END));
  assert.deepEqual(await store.unsentAlerts(), []);
});

test('the photo counts of a run are those of every page of its searches', async (t) => {
  const { client, store } = await setUp(t);
  const counted = (listings: number) => ({ allowed: true, listings, listingsWithPhotos: 1, kept: 4, dropped: [] });
  const collection = (search: string, startedAt: string, counts: object | null) => ({
    sql: "INSERT INTO collections (search, started_at, pages, state, photo_counts) VALUES (?, ?, 2, 'complete', ?)",
    args: [search, startedAt, counts && JSON.stringify(counts)],
  });
  await client.batch(
    [
      collection('a', STARTED, { 1: counted(30), 2: counted(12) }),
      collection('b', STARTED, { 1: { allowed: false } }),
      collection('c', STARTED, null),
      collection('a', BEFORE, { 1: counted(5) }),
      collection('elsewhere', STARTED, { 1: counted(6) }),
    ],
    'write',
  );

  assert.deepEqual(await store.photoCounts(['a', 'b', 'c'], STARTED), [counted(30), counted(12), { allowed: false }]);
  assert.deepEqual(await store.photoCounts(['c'], STARTED), []);
});
