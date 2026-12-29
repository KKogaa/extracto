import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { Binary } from 'mongodb';
import { RawPageCollection, RawPageRecord, RawPageStore } from '../src/raw-pages/raw-page-store';
import type { FetchResult } from '../src/types';
import { fakeCollection, LIMITS, mongoError } from './fake-raw-pages';

const day = (number: number) => new Date(Date.UTC(2026, 0, number));
const BYTES_PER_GB = 1_000_000_000;
const SECRETS = /invented-host|invented-user|invented-password/;

const page = (jobId: string, facts: Partial<FetchResult> = {}): FetchResult => ({
  jobId,
  url: `https://pages.invalid/${jobId}`,
  html: '<html><body>Departamento inventado, año 1</body></html>',
  statusCode: 200,
  fetchedAt: day(1),
  extractedData: { cards: [{ title: 'Invented home', price: 1000, gone: null }] },
  ...facts,
});

function newStore() {
  const { pages, database, records } = fakeCollection();
  return { store: new RawPageStore(pages, database, LIMITS), pages, records };
}

async function storeOverLimit(t: TestContext, states: readonly RawPageRecord['state'][], pagesThatFit: number) {
  t.mock.timers.enable({ apis: ['Date'], now: day(1) });
  const { pages, database, records } = fakeCollection();
  const filling = new RawPageStore(pages, database, LIMITS);
  for (const [index, state] of states.entries()) {
    t.mock.timers.setTime(day(index + 1).getTime());
    const jobId = String.fromCharCode('a'.charCodeAt(0) + index);
    await filling.save(page(jobId, { fetchedAt: day(20 - index) }));
    if (state !== 'waiting') await filling.recordOutcome(jobId, { state, reason: null, parserVersion: 1 });
  }
  const maxGb = (records()[0].compressedSize * pagesThatFit) / BYTES_PER_GB;
  const store = new RawPageStore(pages, database, { ...LIMITS, maxGb });
  return { store, pages, left: () => records().map(({ _id }) => _id) };
}

const COMPLETED = { state: 'completed', reason: null, parserVersion: 1 } as const;

test('a saved page is one compact waiting record', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: day(2) });
  const { store, records } = newStore();
  const collection = { search: 'https://pages.invalid/search', startedAt: day(1).toISOString(), page: 1, pages: 2 };

  await store.save(page('a'), collection);

  const [{ content, compressedSize, ...record }] = records();
  assert.deepEqual(record, {
    _id: 'a',
    url: 'https://pages.invalid/a',
    statusCode: 200,
    collection,
    fetchedAt: day(1),
    storedAt: day(2),
    state: 'waiting',
  });
  assert.equal(compressedSize, content?.length());
  assert.deepEqual([...content!.value().slice(0, 2)], [0x1f, 0x8b]);
});

test('screenshots, headers and action results are not saved', async () => {
  const { store, records } = newStore();

  await store.save(
    page('a', {
      screenshot: 'invented-screenshot',
      headers: { 'set-cookie': 'invented-cookie' },
      actionResults: [{ success: true, action: { type: 'click' }, data: 'invented-result', duration: 1 }],
    })
  );
  const waiting = await store.waitingPage('a');
  assert.ok(waiting?.kind === 'readable');

  assert.deepEqual(Object.keys(records()[0]).sort(), [
    '_id', 'collection', 'compressedSize', 'content', 'fetchedAt', 'state', 'statusCode', 'storedAt', 'url',
  ]);
  assert.deepEqual(waiting.result, page('a'));
});

test('saving a job again keeps one record and its state', async () => {
  const { store, records } = newStore();
  await store.save(page('a'));
  await store.recordOutcome('a', COMPLETED);

  await store.save(page('a', { html: 'another copy' }));

  assert.equal(records().length, 1);
  assert.equal(records()[0].state, 'completed');
  assert.deepEqual(await store.waitingJobIds(), []);
  assert.equal(await store.waitingPage('a'), null);
});

test('waiting pages are listed oldest fetchedAt first and read as they were saved', async () => {
  const { store } = newStore();
  const newer = page('newer', { fetchedAt: day(3) });
  const older = page('older', { fetchedAt: day(2), statusCode: undefined, extractedData: undefined });
  await store.save(newer);
  await store.save(older);

  assert.deepEqual(await store.waitingJobIds(), ['older', 'newer']);
  const first = await store.waitingPage('older');
  const second = await store.waitingPage('newer');

  const { url } = older;
  assert.deepEqual(first, { kind: 'readable', job: { jobId: 'older', url, collection: undefined }, result: older });
  assert.ok(second?.kind === 'readable');
  assert.deepEqual(second.result, newer);
});

test('a waiting page that cannot be read says why, without its content', async () => {
  const { store, pages } = newStore();
  const collection = { search: 'https://pages.invalid/search', startedAt: day(1).toISOString(), page: 1, pages: 2 };
  const unreadable = { kind: 'unreadable', job: { jobId: 'a', url: 'https://pages.invalid/a', collection }, statusCode: 200 };
  await store.save(page('a'), collection);

  for (const [content, kind] of [[Buffer.from('invented text'), 'Error'], [gzipSync('<p>invented'), 'SyntaxError']] as const) {
    await pages.updateOne({ _id: 'a' }, { $set: { content: new Binary(content) } });
    assert.deepEqual(await store.waitingPage('a'), { ...unreadable, reason: `The stored page can't be read: ${kind}` });
  }
});

test('only pages still waiting and fetched before the given time are counted', async () => {
  const { store } = newStore();
  await store.save(page('old', { fetchedAt: day(1) }));
  await store.save(page('done', { fetchedAt: day(1) }));
  await store.save(page('new', { fetchedAt: day(3) }));
  await store.recordOutcome('done', COMPLETED);

  assert.equal(await store.countWaiting(day(3)), 1);
});

test('a date that arrives as text from the queue is stored as a date', async () => {
  const { store, records } = newStore();

  await store.save(JSON.parse(JSON.stringify(page('a'))));

  assert.deepEqual(records()[0].fetchedAt, day(1));
});

test('an outcome records the state, the reason, the parser version and the time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: day(2) });
  const { store, records } = newStore();
  await store.save(page('a'));
  t.mock.timers.setTime(day(3).getTime());

  await store.recordOutcome('a', { state: 'needs_review', reason: 'no listings on the page', parserVersion: 4 });

  const [{ state, reason, parserVersion, processedAt }] = records();
  assert.deepEqual(
    { state, reason, parserVersion, processedAt },
    { state: 'needs_review', reason: 'no listings on the page', parserVersion: 4, processedAt: day(3) }
  );
});

test('a page too large for one document waits without its content, and says why it cannot be read', async () => {
  const { store, records } = newStore();
  const incompressible = randomBytes(22 * 1024 * 1024).toString('base64');

  await store.save(page('big', { html: incompressible }));

  const [record] = records();
  assert.equal(record.content, undefined);
  assert.equal(record.state, 'waiting');
  assert.ok(record.compressedSize > 16 * 1024 * 1024);
  assert.deepEqual(await store.waitingPage('big'), {
    kind: 'unreadable',
    job: { jobId: 'big', url: 'https://pages.invalid/big', collection: undefined },
    statusCode: 200,
    reason: `The page is too large to store: ${record.compressedSize} bytes compressed`,
  });
});

test('every page expires 14 days after it was stored, whatever its state', async () => {
  const { pages, database, indexes } = fakeCollection();

  await new RawPageStore(pages, database, LIMITS).prepare();

  assert.equal(indexes.get('storedAt'), 14 * 24 * 60 * 60);
});

test('a changed retention replaces the expiry the pages already have', async () => {
  const { pages, database, indexes } = fakeCollection();
  await new RawPageStore(pages, database, LIMITS).prepare();

  await new RawPageStore(pages, database, { ...LIMITS, retentionDays: 3 }).prepare();
  await new RawPageStore(pages, database, { ...LIMITS, retentionDays: 3 }).prepare();

  assert.equal(indexes.get('storedAt'), 3 * 24 * 60 * 60);
});

test('a retention of part of a day is never rounded down to nothing', async () => {
  const { pages, database, indexes } = fakeCollection();

  await new RawPageStore(pages, database, { ...LIMITS, retentionDays: 0.000001 }).prepare();

  assert.equal(indexes.get('storedAt'), 1);
});

test('a changed expiry that is refused stops the preparation', async () => {
  const { pages, database } = fakeCollection();
  await new RawPageStore(pages, database, LIMITS).prepare();
  database.command = () => Promise.reject(mongoError('Unauthorized'));

  await assert.rejects(new RawPageStore(pages, database, { ...LIMITS, retentionDays: 3 }).prepare(), {
    message: 'Raw page expiry failed: MongoServerError Unauthorized',
  });
});

test('above the limit the pages stored first go, in any processed state, until the rest fit', async (t) => {
  const states = ['failed', 'needs_review', 'waiting', 'completed', 'completed'] as const;
  const { store, left } = await storeOverLimit(t, states, 2.5);

  assert.equal(await store.deleteOverLimit(), 3);

  assert.deepEqual(left(), ['c', 'e']);
  assert.equal(store.isFull, false);
});

test('two checks at once delete no more than one', async (t) => {
  const { store, left } = await storeOverLimit(t, ['completed', 'completed', 'completed', 'completed'], 3);

  const deleted = await Promise.all([store.deleteOverLimit(), store.deleteOverLimit()]);

  assert.deepEqual(deleted, [1, 0]);
  assert.deepEqual(left(), ['b', 'c', 'd']);
});

test('a check still runs after one that failed', async (t) => {
  const { store, pages, left } = await storeOverLimit(t, ['completed', 'completed'], 1);
  const { aggregate } = pages;
  pages.aggregate = () => ({ toArray: () => Promise.reject(mongoError('Interrupted')) });
  await assert.rejects(store.deleteOverLimit());
  pages.aggregate = aggregate;

  assert.equal(await store.deleteOverLimit(), 1);
  assert.deepEqual(left(), ['b']);
});

test('pages that add up to the limit are all kept', async (t) => {
  const { store, left } = await storeOverLimit(t, ['completed', 'completed'], 2);

  assert.equal(await store.deleteOverLimit(), 0);

  assert.deepEqual(left(), ['a', 'b']);
  assert.equal(store.isFull, false);
});

test('an empty store has nothing to delete', async () => {
  const { store } = newStore();

  assert.equal(await store.deleteOverLimit(), 0);
  assert.equal(store.isFull, false);
});

test('with only waiting pages over the limit none is deleted and the store is full, until they are processed', async (t) => {
  const { store, left } = await storeOverLimit(t, ['waiting', 'waiting'], 1);

  assert.equal(await store.deleteOverLimit(), 0);
  assert.deepEqual(left(), ['a', 'b']);
  assert.equal(store.isFull, true);

  await store.recordOutcome('b', COMPLETED);
  assert.equal(await store.deleteOverLimit(), 1);
  assert.deepEqual(left(), ['a']);
  assert.equal(store.isFull, false);
});

test('a page kept without its content does not count towards the limit and is not deleted for it', async () => {
  const { pages, database, records } = fakeCollection();
  const store = new RawPageStore(pages, database, { ...LIMITS, maxContentBytes: 200, maxGb: 300 / BYTES_PER_GB });
  await store.save(page('big', { html: randomBytes(1_000).toString('base64') }));
  await store.save(page('small'));

  assert.equal(await store.deleteOverLimit(), 0);
  assert.equal(store.isFull, false);
  assert.equal(records().length, 2);
});

const calls: [string, (store: RawPageStore) => Promise<unknown>][] = [
  ['save', (store) => store.save(page('a'))],
  ['list', (store) => store.waitingJobIds()],
  ['read', (store) => store.waitingPage('a')],
  ['count', (store) => store.countWaiting(day(1))],
  ['outcome', (store) => store.recordOutcome('a', COMPLETED)],
  ['reprocess count', (store) => store.previewReprocess('urbania.pe', 1, false)],
  ['expiry', (store) => store.prepare()],
  ['size check', (store) => store.deleteOverLimit()],
];

function storeThat(answer: () => Promise<never>): RawPageStore {
  const pages: RawPageCollection = {
    collectionName: 'raw_pages',
    createIndex: answer,
    updateOne: answer,
    updateMany: answer,
    find: () => ({ toArray: answer }),
    findOne: answer,
    countDocuments: answer,
    findOneAndDelete: answer,
    aggregate: () => ({ toArray: answer }),
  };
  return new RawPageStore(pages, { command: answer }, LIMITS);
}

for (const [operation, call] of calls) {
  test(`a failed ${operation} names the kind of error and nothing from its message`, async () => {
    const store = storeThat(() => Promise.reject(mongoError('AuthenticationFailed')));

    await assert.rejects(call(store), (error: Error) => {
      assert.equal(error.message, `Raw page ${operation} failed: MongoServerError AuthenticationFailed`);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(error.stack ?? '', SECRETS);
      return true;
    });
  });

  test(`a ${operation} that gets no answer fails before 10 seconds`, async (t: TestContext) => {
    let reached = () => {};
    const called = new Promise<void>((resolve) => (reached = resolve));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const store = storeThat(() => {
      reached();
      return new Promise<never>(() => {});
    });
    let failure: Error | undefined;
    const pending = call(store).catch((error: Error) => (failure = error));
    await called;

    t.mock.timers.tick(9_999);
    await settle();
    await pending;

    assert.equal(failure?.message, `Raw page ${operation} failed: no answer in time`);
  });
}

test('reprocess pages are listed oldest first apart from waiting pages and are not deleted for size', async (t) => {
  const { store, pages } = newStore();
  await store.save(page('w', { fetchedAt: day(1) }));
  await store.save(page('r2', { fetchedAt: day(3) }));
  await store.save(page('r1', { fetchedAt: day(2) }));
  await pages.updateOne({ _id: 'r1' }, { $set: { state: 'reprocess' } });
  await pages.updateOne({ _id: 'r2' }, { $set: { state: 'reprocess' } });

  assert.deepEqual(await store.waitingJobIds(), ['w']);
  assert.deepEqual(await store.waitingJobIds('reprocess'), ['r1', 'r2']);
  assert.equal(await store.waitingPage('r1'), null);
  assert.equal((await store.waitingPage('r1', 'reprocess'))?.job.jobId, 'r1');

  const over = await storeOverLimit(t, ['reprocess', 'reprocess'], 1);
  assert.equal(await over.store.deleteOverLimit(), 0);
  assert.deepEqual(over.left(), ['a', 'b']);
  assert.equal(over.store.isFull, true);
});

test('markForReprocess matches only the site domain, skips oversized pages without content, and skips updateMany when empty', async () => {
  const { pages, database } = fakeCollection();
  const store = new RawPageStore(pages, database, { ...LIMITS, maxContentBytes: 200 });
  let updateManyCalls = 0;
  const counted = {
    ...pages,
    async updateMany(...args: Parameters<RawPageCollection['updateMany']>) {
      updateManyCalls++;
      return pages.updateMany(...args);
    },
  };
  const tracked = new RawPageStore(counted, database, { ...LIMITS, maxContentBytes: 200 });

  await store.save(page('exact', { url: 'https://urbania.pe/1' }));
  await store.save(page('sub', { url: 'https://www.urbania.pe/2' }));
  await store.save(page('lookalike', { url: 'https://noturbania.pe/3' }));
  await store.save(page('evil-host', { url: 'https://urbania.pe.evil.test/4' }));
  await store.save(page('userinfo', { url: 'https://urbania.pe@evil.test/5' }));
  await store.save(page('query', { url: 'https://evil.test/?next=https://urbania.pe/6' }));
  await store.save(page('big', { url: 'https://urbania.pe/big', html: randomBytes(1_000).toString('base64') }));
  for (const id of ['exact', 'sub', 'lookalike', 'evil-host', 'userinfo', 'query', 'big']) {
    await pages.updateOne({ _id: id }, { $set: { state: 'completed', parserVersion: 1 } });
  }

  assert.deepEqual(await tracked.markForReprocess('urbania.pe', 1, false), { counts: [], marked: 0 });
  assert.equal(updateManyCalls, 0);

  const result = await tracked.markForReprocess('urbania.pe', 2, false);
  assert.equal(updateManyCalls, 1);
  assert.deepEqual(result, {
    counts: [{ state: 'completed', parserVersion: 1, count: 2 }],
    marked: 2,
  });
  assert.deepEqual(
    (await store.waitingJobIds('reprocess')).sort(),
    ['exact', 'sub'],
  );
});

test('a failed reprocess mark names the kind of error and nothing from its message', async () => {
  const { pages, database } = fakeCollection();
  const store = new RawPageStore(
    { ...pages, updateMany: () => Promise.reject(mongoError('AuthenticationFailed')) },
    database,
    LIMITS,
  );
  await store.save(page('a', { url: 'https://urbania.pe/1' }));
  await pages.updateOne({ _id: 'a' }, { $set: { state: 'completed', parserVersion: 1 } });

  await assert.rejects(store.markForReprocess('urbania.pe', 2, false), (error: Error) => {
    assert.equal(error.message, 'Raw page reprocess mark failed: MongoServerError AuthenticationFailed');
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.stack ?? '', SECRETS);
    return true;
  });
});

test('a reprocess mark that gets no answer fails before 10 seconds', async (t: TestContext) => {
  const { pages, database } = fakeCollection();
  let reached = () => {};
  const called = new Promise<void>((resolve) => (reached = resolve));
  const store = new RawPageStore(
    {
      ...pages,
      updateMany: () => {
        reached();
        return new Promise<never>(() => {});
      },
    },
    database,
    LIMITS,
  );
  await store.save(page('a', { url: 'https://urbania.pe/1' }));
  await pages.updateOne({ _id: 'a' }, { $set: { state: 'completed', parserVersion: 1 } });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  let failure: Error | undefined;
  const pending = store.markForReprocess('urbania.pe', 2, false).catch((error: Error) => (failure = error));
  await called;
  t.mock.timers.tick(9_999);
  await settle();
  await pending;

  assert.equal(failure?.message, 'Raw page reprocess mark failed: no answer in time');
});

test('nextPages survive storage, old records without them still load, and hasPageOf finds stored pages', async () => {
  const { store, database, pages } = newStore();
  const collection = { search: 'https://pages.invalid/search', startedAt: day(1).toISOString(), page: 1, pages: 3 };
  const nextPages = [{ url: 'https://pages.invalid/search?page=2', collection: { ...collection, page: 2 } }];
  const indexNames: string[] = [];
  const indexedStore = new RawPageStore(
    {
      ...pages,
      async createIndex(keys, options) {
        indexNames.push(Object.keys(keys).join(','));
        return pages.createIndex(keys, options);
      },
    },
    database,
    LIMITS,
  );
  await indexedStore.prepare();
  assert.ok(indexNames.includes('collection.search,collection.startedAt,collection.page'));

  await store.save(page('with-next'), collection, nextPages);
  await store.save(page('legacy'), { ...collection, page: 2 });

  const withNext = await store.waitingPage('with-next');
  const legacy = await store.waitingPage('legacy');
  assert.deepEqual(withNext?.job.nextPages, nextPages);
  assert.equal(legacy?.job.nextPages, undefined);
  assert.equal(await store.hasPageOf(collection), true);
  assert.equal(await store.hasPageOf({ ...collection, page: 3 }), false);
});

test('saveFailure stores an unreadable waiting record with nextPages that is skipped by reprocess and size eviction', async () => {
  const { store } = newStore();
  const collection = { search: 'https://pages.invalid/search', startedAt: day(1).toISOString(), page: 2, pages: 4 };
  const nextPages = [{ url: 'https://pages.invalid/search?page=3', collection: { ...collection, page: 3 } }];

  await store.saveFailure({ jobId: 'failed-2', url: 'https://pages.invalid/2', collection, nextPages }, 'timeout', 504);

  const waiting = await store.waitingPage('failed-2');
  assert.deepEqual(waiting, {
    kind: 'unreadable',
    job: { jobId: 'failed-2', url: 'https://pages.invalid/2', collection, nextPages },
    statusCode: 504,
    reason: 'timeout',
  });
  assert.equal(await store.hasPageOf(collection), true);
  assert.deepEqual(await store.previewReprocess('pages.invalid', 99, true), []);
});

test('newest yields readable pages newest first for one domain, skipping oversized or deleted records and honoring limit', async () => {
  const { pages, database } = fakeCollection();
  const events: string[] = [];
  const traced: typeof pages = {
    ...pages,
    find(filter, options) {
      if ('url' in filter) {
        assert.deepEqual(options.projection, { _id: 1 });
        events.push(`find:${options.limit}`);
      }
      return pages.find(filter as never, options as never) as never;
    },
    async findOne(filter) {
      events.push(`findOne:${filter._id}`);
      return pages.findOne(filter);
    },
  };
  const store = new RawPageStore(traced, database, LIMITS);
  await store.save(page('old', { url: 'https://pages.invalid/old', fetchedAt: day(1) }));
  await store.save(page('mid', { url: 'https://www.pages.invalid/mid', fetchedAt: day(2) }));
  await store.save(page('new', { url: 'https://pages.invalid/new', fetchedAt: day(3) }));
  await store.save(page('other', { url: 'https://other.invalid/x', fetchedAt: day(4) }));
  await store.saveFailure({ jobId: 'too-big', url: 'https://pages.invalid/big' }, 'too large');
  await store.recordOutcome('mid', COMPLETED);

  const emptyZero = [];
  for await (const item of store.newest('pages.invalid', 0)) emptyZero.push(item);
  assert.deepEqual(emptyZero, []);

  const emptyNegative = [];
  for await (const item of store.newest('pages.invalid', -1)) emptyNegative.push(item);
  assert.deepEqual(emptyNegative, []);

  const topTwo = [];
  for await (const item of store.newest('pages.invalid', 2)) {
    events.push(`yielded:${item.job.jobId}`);
    topTwo.push(item);
  }
  assert.deepEqual(
    topTwo.map((entry) => entry.job.jobId),
    ['new', 'mid'],
  );
  assert.equal(topTwo[0].kind, 'readable');
  assert.equal(topTwo[1].kind, 'readable');
  assert.deepEqual(events, ['find:2', 'findOne:new', 'yielded:new', 'findOne:mid', 'yielded:mid']);
});

test('stores and restores advert metadata, and newest skips advert pages unless asked for them', async () => {
  const { pages, database } = fakeCollection();
  const store = new RawPageStore(pages, database, LIMITS);
  const advert = { id: 'adv-9', requestedAt: day(2).toISOString() };

  await store.save(page('search', { url: 'https://pages.invalid/search', fetchedAt: day(1) }));
  await store.save(page('adv', { url: 'https://pages.invalid/advert/9', fetchedAt: day(3) }), undefined, undefined, advert);
  await store.saveFailure(
    { jobId: 'adv-fail', url: 'https://pages.invalid/advert/10', advert: { id: 'adv-10', requestedAt: day(3).toISOString() } },
    'timeout',
    504,
  );

  const restored = await store.waitingPage('adv');
  assert.deepEqual(restored?.job.advert, advert);

  const restoredFail = await store.waitingPage('adv-fail');
  assert.deepEqual(restoredFail?.job.advert, { id: 'adv-10', requestedAt: day(3).toISOString() });

  const searchOnly: string[] = [];
  for await (const item of store.newest('pages.invalid', 10)) searchOnly.push(item.job.jobId);
  assert.deepEqual(searchOnly, ['search']);

  const advertsOnly: string[] = [];
  for await (const item of store.newest('pages.invalid', 10, { advert: true })) advertsOnly.push(item.job.jobId);
  assert.deepEqual(advertsOnly, ['adv']);
});

test('markForReprocess separates search pages and advert pages by version', async () => {
  const { pages, database } = fakeCollection();
  const store = new RawPageStore(pages, database, LIMITS);
  const advert = { id: 'adv-1', requestedAt: day(1).toISOString() };

  await store.save(page('search', { url: 'https://roomver.com/distrito/miraflores/', fetchedAt: day(1) }));
  await store.recordOutcome('search', { state: 'completed', reason: null, parserVersion: 3 });

  await store.save(page('adv', { url: 'https://roomver.com/aquilerhabitaciones/1', fetchedAt: day(1) }), undefined, undefined, advert);
  await store.recordOutcome('adv', { state: 'completed', reason: null, parserVersion: 1 });

  const searchMark = await store.markForReprocess('roomver.com', 4, false);
  assert.equal(searchMark.marked, 1);
  assert.equal(await store.waitingPage('search', 'reprocess') !== null, true);
  assert.equal(await store.waitingPage('adv', 'reprocess'), null);

  const advertMark = await store.markForReprocess('roomver.com', 2, false, { advert: true });
  assert.equal(advertMark.marked, 1);
  assert.equal(await store.waitingPage('adv', 'reprocess') !== null, true);
});
