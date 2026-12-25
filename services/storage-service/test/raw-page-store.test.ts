import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { BSON } from 'mongodb';
import { RawPageCollection, RawPageRecord, RawPageStore } from '../src/raw-pages/raw-page-store';
import type { FetchResult } from '../src/types';

const day = (number: number) => new Date(Date.UTC(2026, 0, number));
const LIMITS = { deadlineMs: 9_000, maxContentBytes: 15 * 1024 * 1024 };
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

/** Keeps each record as the bytes MongoDB would, with its document size limit. */
function fakeCollection() {
  const documents = new Map<string, Uint8Array>();
  const read = (bytes: Uint8Array) => BSON.deserialize(bytes) as RawPageRecord;
  const write = (record: RawPageRecord) => {
    const bytes = BSON.serialize(record);
    assert.ok(bytes.length <= 16 * 1024 * 1024, 'document too large for MongoDB');
    documents.set(record._id, bytes);
  };
  const pages: RawPageCollection = {
    createIndex: async () => 'state_1_fetchedAt_1',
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
  };
  return { pages, records: () => [...documents.values()].map(read) };
}

function newStore() {
  const { pages, records } = fakeCollection();
  return { store: new RawPageStore(pages, LIMITS), records };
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

const calls: [string, (store: RawPageStore) => Promise<unknown>][] = [
  ['save', (store) => store.save(page('a'))],
  ['read', (store) => store.nextWaiting()],
  ['outcome', (store) => store.recordOutcome('a', COMPLETED)],
];

function collectionThat(answer: () => Promise<never>): RawPageCollection {
  return { createIndex: answer, updateOne: answer, findOne: answer };
}

for (const [operation, call] of calls) {
  test(`a failed ${operation} names the kind of error and nothing from its message`, async () => {
    const refused = Object.assign(new Error('invented-user:invented-password@invented-host refused'), {
      name: 'MongoServerError',
      codeName: 'AuthenticationFailed',
    });
    const store = new RawPageStore(collectionThat(() => Promise.reject(refused)), LIMITS);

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
    const store = new RawPageStore(
      collectionThat(() => {
        reached();
        return new Promise<never>(() => {});
      }),
      LIMITS
    );
    let failure: Error | undefined;
    const pending = call(store).catch((error: Error) => (failure = error));
    await called;

    t.mock.timers.tick(9_999);
    await settle();
    await pending;

    assert.equal(failure?.message, `Raw page ${operation} failed: no answer in time`);
  });
}
