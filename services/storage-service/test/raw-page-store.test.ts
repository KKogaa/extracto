import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { BSON } from 'mongodb';
import { RawPageCollection, RawPageDatabase, RawPageRecord, RawPageStore } from '../src/raw-pages/raw-page-store';
import type { FetchResult } from '../src/types';

const day = (number: number) => new Date(Date.UTC(2026, 0, number));
const LIMITS = { deadlineMs: 9_000, maxContentBytes: 15 * 1024 * 1024, retentionDays: 14, maxGb: 10 };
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

const mongoError = (codeName: string) =>
  Object.assign(new Error('invented-user:invented-password@invented-host refused'), {
    name: 'MongoServerError',
    codeName,
  });

/** Keeps each record as the bytes MongoDB would, with its document size limit. */
function fakeCollection() {
  const documents = new Map<string, Uint8Array>();
  const indexes = new Map<string, number | undefined>();
  const read = (bytes: Uint8Array) => BSON.deserialize(bytes) as RawPageRecord;
  const write = (record: RawPageRecord) => {
    const bytes = BSON.serialize(record);
    assert.ok(bytes.length <= 16 * 1024 * 1024, 'document too large for MongoDB');
    documents.set(record._id, bytes);
  };
  const pages: RawPageCollection = {
    collectionName: 'raw_pages',
    async createIndex(keys, options) {
      const name = Object.keys(keys).join();
      const expiry = options?.expireAfterSeconds;
      if (indexes.has(name) && indexes.get(name) !== expiry) throw mongoError('IndexOptionsConflict');
      indexes.set(name, expiry);
    },
    async updateOne({ _id }, update, options) {
      const stored = documents.get(_id);
      if ('$set' in update) {
        if (stored) write({ ...read(stored), ...update.$set });
      } else if (!stored && options?.upsert) {
        write(update.$setOnInsert);
      }
    },
    async findOne({ state }) {
      const matches = [...documents.values()].map(read).filter((record) => record.state === state);
      return matches.sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime())[0] ?? null;
    },
    async findOneAndDelete({ state, compressedSize }) {
      const [oldest] = [...documents.values()]
        .map(read)
        .filter((record) => state.$in.some((wanted) => wanted === record.state))
        .filter((record) => record.compressedSize <= compressedSize.$lte)
        .sort((a, b) => a.storedAt.getTime() - b.storedAt.getTime());
      if (oldest) documents.delete(oldest._id);
      return oldest ?? null;
    },
    aggregate: ([{ $match: { state, compressedSize } }]) => ({
      async toArray() {
        const sizes = [...documents.values()]
          .map(read)
          .filter((record) => state.$in.includes(record.state) && record.compressedSize <= compressedSize.$lte)
          .map((record) => record.compressedSize);
        return sizes.length ? [{ bytes: sizes.reduce((sum, size) => sum + size) }] : [];
      },
    }),
  };
  const database: RawPageDatabase = {
    async command({ collMod, index }) {
      const name = Object.keys(index.keyPattern).join();
      assert.equal(collMod, pages.collectionName);
      assert.ok(indexes.has(name), 'collMod needs an index that exists');
      indexes.set(name, index.expireAfterSeconds);
    },
  };
  return { pages, database, indexes, records: () => [...documents.values()].map(read) };
}

function newStore() {
  const { pages, database, records } = fakeCollection();
  return { store: new RawPageStore(pages, database, LIMITS), records };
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
  const waiting = await store.nextWaiting();

  assert.deepEqual(Object.keys(records()[0]).sort(), [
    '_id', 'collection', 'compressedSize', 'content', 'fetchedAt', 'state', 'statusCode', 'storedAt', 'url',
  ]);
  assert.deepEqual(waiting?.result, page('a'));
});

test('saving a job again keeps one record and its state', async () => {
  const { store, records } = newStore();
  await store.save(page('a'));
  await store.recordOutcome('a', COMPLETED);

  await store.save(page('a', { html: 'another copy' }));

  assert.equal(records().length, 1);
  assert.equal(records()[0].state, 'completed');
  assert.equal(await store.nextWaiting(), null);
});

test('waiting pages are read oldest fetchedAt first, as they were saved', async () => {
  const { store } = newStore();
  const newer = page('newer', { fetchedAt: day(3) });
  const older = page('older', { fetchedAt: day(2), statusCode: undefined, extractedData: undefined });
  await store.save(newer);
  await store.save(older);

  const first = await store.nextWaiting();
  await store.recordOutcome('older', COMPLETED);
  const second = await store.nextWaiting();

  assert.deepEqual(first, { result: older, collection: undefined });
  assert.deepEqual(second?.result, newer);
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

test('a page too large for one document is kept without its content, as failed', async () => {
  const { store, records } = newStore();
  const incompressible = randomBytes(22 * 1024 * 1024).toString('base64');

  await store.save(page('big', { html: incompressible }));

  const [record] = records();
  assert.equal(record.content, undefined);
  assert.equal(record.state, 'failed');
  assert.ok(record.compressedSize > 16 * 1024 * 1024);
  assert.equal(record.reason, `The page is too large to store: ${record.compressedSize} bytes compressed`);
  assert.equal(record.url, 'https://pages.invalid/big');
  assert.equal(await store.nextWaiting(), null);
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
  ['read', (store) => store.nextWaiting()],
  ['outcome', (store) => store.recordOutcome('a', COMPLETED)],
  ['expiry', (store) => store.prepare()],
  ['size check', (store) => store.deleteOverLimit()],
];

function storeThat(answer: () => Promise<never>): RawPageStore {
  const pages: RawPageCollection = {
    collectionName: 'raw_pages',
    createIndex: answer,
    updateOne: answer,
    findOne: answer,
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
