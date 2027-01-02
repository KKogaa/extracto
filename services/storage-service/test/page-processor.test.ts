import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Binary } from 'mongodb';
import { RawPageStore } from '../src/raw-pages/raw-page-store';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { PageProcessor } from '../src/services/page-processor';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProductStore } from '../src/turso/product-store';
import { TursoProjectStore } from '../src/turso/project-store';
import type { CollectionPage, FetchResult } from '../src/types';
import { fakeCollection, LIMITS } from './fake-raw-pages';

const SEARCH = 'https://urbania.pe/buscar/alquiler-de-departamentos-en-valle-inventado--ciudad-ficticia--ciudad-ficticia';
const CARDS = readFileSync(join(__dirname, 'fixtures', 'property-search-cards.html'), 'utf-8');
const MINUTE = 60_000;
const day = (number: number) => new Date(Date.UTC(2026, 0, number));
const COLLECTION: CollectionPage = { search: SEARCH, startedAt: day(1).toISOString(), page: 1, pages: 2, pageParam: 'page' };
const COMPLETED = { state: 'completed', reason: null, parserVersion: 8 } as const;

const page = (jobId: string, facts: Partial<FetchResult> = {}): FetchResult => ({
  jobId,
  url: SEARCH,
  html: CARDS,
  statusCode: 200,
  fetchedAt: day(1),
  ...facts,
});

function silence(t: TestContext) {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const outcomes = () =>
    log.mock.calls
      .map(({ arguments: [line] }) => String(line))
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
  return { outcomes };
}

const tursoAnswers = async () => {};

function setUp(
  t: TestContext,
  recordFetched?: JobOutcomeService['recordFetched'],
  { limits = LIMITS, checkTurso = tursoAnswers } = {},
) {
  silence(t);
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, limits);
  const processed: string[] = [];
  const reprocessed: string[] = [];
  const refused = new Set<string>();
  const processor = new PageProcessor(store, {
    recordFetched:
      recordFetched ??
      (async ({ jobId }) => {
        if (refused.has(jobId)) throw new Error('invented refusal');
        processed.push(jobId);
        return COMPLETED;
      }),
    recordReprocessed: async ({ jobId }) => {
      if (refused.has(jobId)) throw new Error('invented refusal');
      reprocessed.push(jobId);
      return COMPLETED;
    },
    recordFailure: async () => {},
  }, checkTurso);
  t.after(() => processor.stop());
  const states = () => raw.records().map(({ _id, state }) => [_id, state]);
  return { ...raw, store, processor, processed, reprocessed, refused, states };
}

async function setUpTurso(t: TestContext) {
  const logged = silence(t);
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  const stores = [
    new TursoProductStore(client),
    new TursoHomeStore(client),
    new TursoCollectionStore(client, {
      abandonedAfterMs: 24 * 60 * 60 * 1000,
      minFailedInARow: 2,
      confirmedNextLinkHosts: ['urbania.pe'],
    }),
  ] as const;
  const processor = new PageProcessor(
    store,
    new JobOutcomeService(...stores, { request: async () => null }, {
      saveFetched: async () => {},
      saveReprocessed: async () => {},
    }, new TursoProjectStore(client), { saveFetched: async () => {}, saveReprocessed: async () => {} }),
    () => client.execute('SELECT 1'),
  );
  t.after(() => processor.stop());
  const rowsOf = async (table: string) => (await client.execute(`SELECT * FROM ${table}`)).rows.map((row) => ({ ...row }));
  const rows = async () => ({
    homes: await rowsOf('homes'),
    links: await rowsOf('home_sources'),
    prices: await rowsOf('home_prices'),
    collections: await rowsOf('collections'),
    pages: await rowsOf('collection_pages'),
  });
  const outcomeOf = (jobId: string) => {
    const record = raw.records().find(({ _id }) => _id === jobId);
    return { state: record?.state, reason: record?.reason, parserVersion: record?.parserVersion };
  };
  return { ...logged, ...raw, client, store, processor, rows, outcomeOf };
}

test('a waiting page reaches Turso with its collection, and its record says so', async (t) => {
  const { store, processor, rows, outcomeOf } = await setUpTurso(t);
  await store.save(page('a'), COLLECTION);

  await processor.run();

  const { links, prices, pages } = await rows();
  assert.deepEqual([links.length, prices.length], [2, 2]);
  assert.deepEqual(pages.map(({ page: number, problem }) => [number, problem]), [[1, null]]);
  assert.deepEqual(outcomeOf('a'), COMPLETED);
});

test('three complete collections mark a missing listing inactive', async (t) => {
  const { store, processor, rows } = await setUpTurso(t);
  await store.save(page('a'));
  const oneCard = CARDS.replaceAll('900000002', '900000001');
  const firstPage = `${CARDS.replaceAll('90000000', '90000001')}<a href="?page=2">2</a>`;
  const runs = [[2, CARDS], [3, oneCard], [4, oneCard], [5, oneCard]] as const;
  const collected = runs.flatMap(([number, html]) =>
    [firstPage, html, html].map((pageHtml, index) => ({
      result: page(`run-${number}-${index}`, {
        url: index === 0 ? SEARCH : `${SEARCH}?page=${index + 1}`,
        html: pageHtml,
        fetchedAt: new Date(day(number).getTime() + index),
      }),
      collection: { search: SEARCH, startedAt: day(number).toISOString(), page: index + 1, pages: 3, pageParam: 'page' },
    })),
  );
  for (const { result, collection } of collected) await store.save(result, collection);

  await processor.run();

  const { collections, links } = await rows();
  assert.deepEqual(collections.map(({ state }) => state), Array(4).fill('complete'));
  assert.deepEqual(links.map(({ listing_id, active }) => [listing_id, active]), [
    ['900000001', 1],
    ['900000002', 0],
    ['900000011', 1],
    ['900000012', 1],
  ]);
});

test('a page whose outcome was not recorded is processed again and repeats no row or price', async (t) => {
  const { store, pages, processor, rows, outcomeOf } = await setUpTurso(t);
  await store.save(page('a'), COLLECTION);
  const { updateOne } = pages;
  pages.updateOne = () => Promise.reject(new Error('invented stop'));
  await processor.run();
  const before = await rows();
  assert.equal(before.links.length, 2);
  assert.equal(outcomeOf('a').state, 'waiting');

  pages.updateOne = updateOne;
  await processor.run();

  assert.deepEqual(await rows(), before);
  assert.deepEqual(outcomeOf('a'), COMPLETED);
});

test('while Turso is down a page stays waiting with nothing written, and is processed afterwards', async (t) => {
  const { client, store, processor, rows, outcomeOf } = await setUpTurso(t);
  await store.save(page('a'), COLLECTION);
  const before = await rows();
  const outage = t.mock.method(client, 'batch', () => Promise.reject(new Error('invented Turso outage')));

  await processor.run();
  assert.equal(outcomeOf('a').state, 'waiting');
  assert.deepEqual(await rows(), before);

  outage.mock.restore();
  await processor.run();
  assert.equal((await rows()).links.length, 2);
  assert.deepEqual(outcomeOf('a'), COMPLETED);
});

test('a page without listings, a page that breaks its parser and an unreadable page say why, and the next is processed', async (t) => {
  const { store, pages, processor, rows, outcomes, outcomeOf } = await setUpTurso(t);
  await store.save(page('empty', { html: '<p>nothing here</p>', fetchedAt: day(1) }));
  await store.save(page('broken', { html: 5 as unknown as string, fetchedAt: day(2) }));
  await store.save(page('unreadable', { fetchedAt: day(3) }), COLLECTION);
  await pages.updateOne({ _id: 'unreadable' }, { $set: { content: new Binary(Buffer.from('invented')) } });
  await store.save(page('good', { fetchedAt: day(4) }));

  await processor.run();

  assert.deepEqual(outcomeOf('empty'), {
    state: 'needs_review',
    reason: 'No listings extracted: no listings on the page',
    parserVersion: 8,
  });
  assert.match(outcomeOf('broken').reason ?? '', /Extraction error/);
  assert.equal(outcomeOf('broken').parserVersion, 8);
  const unreadable = { state: 'failed', reason: "The stored page can't be read: Error" };
  assert.deepEqual(outcomeOf('unreadable'), { ...unreadable, parserVersion: null });
  assert.equal(outcomeOf('good').state, 'completed');
  assert.deepEqual(outcomes().map(({ jobId }) => jobId), ['empty', 'broken', 'unreadable', 'good']);
  assert.equal(outcomes()[2].reason, unreadable.reason);
  assert.deepEqual((await rows()).pages.map(({ problem }) => problem), [unreadable.reason]);
});

test('waiting pages are processed oldest first, at start and when requested', async (t) => {
  const { store, processor, processed } = setUp(t);
  await store.save(page('new', { fetchedAt: day(3) }));
  await store.save(page('old', { fetchedAt: day(1) }));
  processor.start();
  await processor.run();
  assert.deepEqual(processed, ['old', 'new']);

  await store.save(page('later', { fetchedAt: day(4) }));
  processor.request();
  await processor.run();

  assert.deepEqual(processed, ['old', 'new', 'later']);
});

test('a refused page stays waiting, the next is processed, and it is tried again within a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { store, processor, processed, refused, states } = setUp(t);
  await store.save(page('a', { fetchedAt: day(1) }));
  await store.save(page('b', { fetchedAt: day(2) }));
  refused.add('a');
  processor.start();
  await processor.run();
  assert.deepEqual(states(), [['a', 'waiting'], ['b', 'completed']]);

  refused.clear();
  t.mock.timers.tick(MINUTE);
  await processor.run();

  assert.deepEqual(processed, ['b', 'a']);
  assert.deepEqual(states(), [['a', 'completed'], ['b', 'completed']]);
});

test('pages that Turso always refuses never hold back the ones behind them', async (t) => {
  const { store, processor, processed, refused } = setUp(t);
  for (const number of [1, 2, 3, 4, 5]) await store.save(page(String(number), { fetchedAt: day(number) }));
  for (const jobId of ['1', '2', '3', '4']) refused.add(jobId);

  await processor.run();

  assert.deepEqual(processed, ['5']);
});

test('a pass ends at the first page when Turso does not answer', async (t) => {
  const outage = new Error('invented Turso outage');
  const tried: string[] = [];
  const recordFetched = async ({ jobId }: FetchResult) => {
    tried.push(jobId);
    throw outage;
  };
  const { store, processor, states } = setUp(t, recordFetched, { checkTurso: () => Promise.reject(outage) });
  await store.save(page('a', { fetchedAt: day(1) }));
  await store.save(page('b', { fetchedAt: day(2) }));

  await assert.rejects(processor.run(), outage);

  assert.deepEqual(tried, ['a']);
  assert.deepEqual(states(), [['a', 'waiting'], ['b', 'waiting']]);
});

test('a full store makes room as soon as its pages are processed', async (t) => {
  const { store, processor, records } = setUp(t, undefined, { limits: { ...LIMITS, maxGb: 1e-9 } });
  await store.save(page('a'));
  await store.deleteOverLimit();
  assert.equal(store.isFull, true);

  await processor.run();

  assert.equal(store.isFull, false);
  assert.deepEqual(records(), []);
});

test('stopping waits for the page being processed and leaves the rest waiting', async (t) => {
  let stopping: Promise<void> | undefined;
  const { store, processor, states } = setUp(t, async () => {
    stopping = processor.stop();
    await settle();
    return COMPLETED;
  });
  await store.save(page('a', { fetchedAt: day(1) }));
  await store.save(page('b', { fetchedAt: day(2) }));

  await processor.run();
  await stopping;
  await processor.run();

  assert.deepEqual(states(), [['a', 'completed'], ['b', 'waiting']]);
});

test('new sightings are processed before reprocessed pages, each oldest first', async (t) => {
  const { store, pages, processor, processed, reprocessed } = setUp(t);
  await store.save(page('r2', { fetchedAt: day(2) }));
  await store.save(page('r1', { fetchedAt: day(1) }));
  await store.save(page('w2', { fetchedAt: day(4) }));
  await store.save(page('w1', { fetchedAt: day(3) }));
  await pages.updateOne({ _id: 'r1' }, { $set: { state: 'reprocess' } });
  await pages.updateOne({ _id: 'r2' }, { $set: { state: 'reprocess' } });

  await processor.run();

  assert.deepEqual(processed, ['w1', 'w2']);
  assert.deepEqual(reprocessed, ['r1', 'r2']);
});

test('a reprocessed page stays marked when Turso fails and is still corrected once Turso is back', async (t) => {
  const { store, pages, processor, reprocessed, refused, states } = setUp(t);
  await store.save(page('r1', { fetchedAt: day(1) }));
  await pages.updateOne({ _id: 'r1' }, { $set: { state: 'reprocess' } });
  refused.add('r1');

  await processor.run();
  assert.deepEqual(states(), [['r1', 'reprocess']]);
  assert.deepEqual(reprocessed, []);

  refused.delete('r1');
  await processor.run();
  assert.deepEqual(states(), [['r1', 'completed']]);
  assert.deepEqual(reprocessed, ['r1']);
});

test('reprocessing an older page after a waiting newer page skips the seen listing, adds the missed one, and skips collections', async (t) => {
  const { store, pages, processor, rows, outcomeOf } = await setUpTurso(t);
  const onlyFirst = CARDS.replaceAll('900000002', '900000001');
  await store.save(page('old', { html: CARDS, fetchedAt: day(1) }), COLLECTION);
  await pages.updateOne({ _id: 'old' }, { $set: { state: 'reprocess', parserVersion: 1 } });
  await store.save(page('new', { html: onlyFirst, fetchedAt: day(2) }));

  await processor.run();

  const { links, collections, pages: collectionPages } = await rows();
  assert.deepEqual(
    links.map(({ listing_id, first_seen_at, last_seen_at }) => [listing_id, first_seen_at, last_seen_at]).sort(),
    [
      ['900000001', day(2).toISOString(), day(2).toISOString()],
      ['900000002', day(1).toISOString(), day(1).toISOString()],
    ],
  );
  assert.deepEqual(collections, []);
  assert.deepEqual(collectionPages, []);
  assert.deepEqual(outcomeOf('old'), COMPLETED);
});

test('a reprocessed page that ended at page 1 keeps needing review for the same reason', async (t) => {
  const { store, pages, processor, outcomeOf } = await setUpTurso(t);
  await store.save(page('a'), { ...COLLECTION, page: 2 });
  await processor.run();
  const marked = outcomeOf('a');

  await pages.updateOne({ _id: 'a' }, { $set: { state: 'reprocess' } });
  await processor.run();

  assert.deepEqual([marked.state, marked.reason], ['needs_review', 'page 2 ended at page 1']);
  assert.deepEqual(outcomeOf('a'), marked);
});

test('an unreadable reprocessed page ends as failed without touching collections', async (t) => {
  const { store, pages, processor, rows, outcomeOf } = await setUpTurso(t);
  await store.save(page('corrupt', { fetchedAt: day(1) }), COLLECTION);
  await pages.updateOne({ _id: 'corrupt' }, { $set: { state: 'reprocess', content: new Binary(Buffer.from('not gzip')) } });

  await processor.run();

  const { collections, pages: collectionPages } = await rows();
  assert.deepEqual(collections, []);
  assert.deepEqual(collectionPages, []);
  assert.equal(outcomeOf('corrupt').state, 'failed');
  assert.equal(outcomeOf('corrupt').parserVersion, null);
});

test('a page whose next-page request fails stays waiting and passes nextPages on retry', async (t) => {
  const nextPages = [{ url: `${SEARCH}?page=2`, collection: { ...COLLECTION, page: 2 } }];
  const received: (typeof nextPages | undefined)[] = [];
  let fail = true;
  const { store, processor, records } = setUp(t, async (_result, _collection, next) => {
    received.push(next);
    if (fail) throw new Error('fetch-api down');
    return COMPLETED;
  });
  await store.save(page('a'), COLLECTION, nextPages);

  await processor.run();
  assert.equal(records()[0].state, 'waiting');

  fail = false;
  await processor.run();
  assert.equal(records()[0].state, 'completed');
  assert.deepEqual(received, [nextPages, nextPages]);
});

test('a saved failed job stays waiting when requesting its next page fails, then retries', async (t) => {
  silence(t);
  const nextPages = [{ url: `${SEARCH}?page=2`, collection: { ...COLLECTION, page: 2 } }];
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  const received: (typeof nextPages | undefined)[] = [];
  let fail = true;
  const processor = new PageProcessor(
    store,
    {
      recordFetched: async () => COMPLETED,
      recordReprocessed: async () => COMPLETED,
      recordFailure: async (job) => {
        received.push(job.nextPages);
        if (fail) throw new Error('fetch-api down');
      },
    },
    tursoAnswers,
  );
  await store.saveFailure({ jobId: 'failed-a', url: SEARCH, collection: COLLECTION, nextPages }, 'timeout', 504);

  await processor.run();
  assert.equal(raw.records()[0].state, 'waiting');

  fail = false;
  await processor.run();
  assert.equal(raw.records()[0].state, 'failed');
  assert.deepEqual(received, [nextPages, nextPages]);
});

test('advert pages route fetched, reprocessed, and failed jobs to advertOutcomes and never call JobOutcomeService', async (t) => {
  const { outcomes } = silence(t);
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  const advert = { id: 'adv-1', requestedAt: day(1).toISOString() };
  const secret = 'invented-secret-phone-5550199';
  const url = `https://roomver.com/aquilerhabitaciones/adv-1?token=${secret}`;
  let searchCalls = 0;

  const processor = new PageProcessor(
    store,
    {
      recordFetched: async () => { searchCalls++; return COMPLETED; },
      recordReprocessed: async () => { searchCalls++; return COMPLETED; },
      recordFailure: async () => { searchCalls++; },
    },
    tursoAnswers,
  );
  t.after(() => processor.stop());

  await store.save(page('adv-fetched', { url, html: `<p>${secret}</p>` }), undefined, undefined, advert);
  await store.save(page('adv-repro', { url, html: `<p>${secret}</p>` }), undefined, undefined, advert);
  await store.recordOutcome('adv-repro', { state: 'completed', reason: null, parserVersion: null });
  await store.markForReprocess('roomver.com', 1, true, { advert: true });
  await store.saveFailure({ jobId: 'adv-fail', url, advert }, `boom ${secret}`, 500);

  await processor.run();

  assert.equal(searchCalls, 0);
  const logged = outcomes();
  assert.equal(logged.length, 3);
  for (const entry of logged) {
    assert.equal(entry.event, 'advert_page');
    assert.equal(entry.site, 'roomver.com');
    assert.equal(entry.advertId, 'adv-1');
    assert.equal(JSON.stringify(entry).includes(secret), false);
    assert.equal('url' in entry, false);
  }
});
