import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { QueueDrainer } from '../src/services/queue-drainer';
import type { CollectionPage, FetchResult, PageRequest } from '../src/types';

const SEARCH = 'https://homes.invalid/search';
const COLLECTION: CollectionPage = { search: SEARCH, startedAt: '2026-01-01T00:00:00.000Z', page: 1, pages: 2 };
const MINUTE = 60_000;

interface FakeJob {
  state: 'completed' | 'failed';
  finishedOn: number;
  returnvalue?: FetchResult;
  failedReason?: string;
  collection?: CollectionPage;
  nextPages?: PageRequest[];
}

const completed = (id: string, finishedOn: number): FakeJob => ({
  state: 'completed',
  finishedOn,
  returnvalue: { jobId: id, url: SEARCH, html: '<p>invented</p>', statusCode: 200, fetchedAt: new Date(0) },
});

class FakeQueue {
  readonly loaded: string[] = [];
  readonly refusedRemovals = new Set<string>();
  readonly jobs: Map<string, FakeJob>;

  constructor(jobs: Record<string, FakeJob> = {}) {
    this.jobs = new Map(Object.entries(jobs));
  }

  async getRanges(states: string[], start = 0, end = 1, asc = false): Promise<string[]> {
    const ids = [...this.jobs]
      .filter(([, { state }]) => states.includes(state))
      .sort(([, a], [, b]) => (asc ? a.finishedOn - b.finishedOn : b.finishedOn - a.finishedOn))
      .map(([id]) => id);
    return ids.slice(start, end === -1 ? undefined : end + 1);
  }

  async getJob(id: string) {
    const job = this.jobs.get(id);
    this.loaded.push(id);
    return (
      job && {
        data: { jobId: id, url: SEARCH, collection: job.collection, nextPages: job.nextPages },
        returnvalue: job.returnvalue,
        remove: async () => {
          if (this.refusedRemovals.has(id)) throw new Error('invented Redis outage');
          this.jobs.delete(id);
        },
      }
    );
  }
}

type DrainerParts = ConstructorParameters<typeof QueueDrainer>;

function setUp(t: TestContext, jobs?: Record<string, FakeJob>, save?: DrainerParts[1]['save']) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const queue = new FakeQueue(jobs);
  const saved: string[] = [];
  const collections: (CollectionPage | undefined)[] = [];
  const savedNextPages: (PageRequest[] | undefined)[] = [];
  const failures: string[] = [];
  const refused = new Set<string>();
  const leftWhenAnnounced: string[][] = [];
  const pages = {
    isFull: false,
    save:
      save ??
      (async ({ jobId }: FetchResult, collection?: CollectionPage, nextPages?: PageRequest[]) => {
        if (refused.has(jobId)) throw new Error('invented MongoDB outage');
        saved.push(jobId);
        collections.push(collection);
        savedNextPages.push(nextPages);
      }),
  };
  const outcomes: DrainerParts[2] = {
    recordFailure: async ({ jobId }, reason) => {
      failures.push(`${jobId}: ${reason}`);
    },
  };
  const announce = () => void leftWhenAnnounced.push([...queue.jobs.keys()]);
  const drainer = new QueueDrainer(queue as unknown as DrainerParts[0], pages, outcomes, announce);
  t.after(() => drainer.stop());
  return { queue, drainer, pages, saved, collections, savedNextPages, failures, refused, leftWhenAnnounced };
}

test('jobs that completed while the service was stopped are saved oldest first and removed at start', async (t) => {
  const jobs = { new: completed('new', 3), old: completed('old', 1), mid: completed('mid', 2) };
  const { queue, drainer, saved } = setUp(t, jobs);

  await drainer.start();

  assert.deepEqual(saved, ['old', 'mid', 'new']);
  assert.equal(queue.jobs.size, 0);
});

test('a page is announced for processing only when its job has left the queue', async (t) => {
  const nextPages: PageRequest[] = [{ url: `${SEARCH}?page=2`, collection: { ...COLLECTION, page: 2 } }];
  const { drainer, collections, savedNextPages, leftWhenAnnounced } = setUp(t, {
    a: { ...completed('a', 1), collection: COLLECTION, nextPages },
    b: completed('b', 2),
  });

  await drainer.run();

  assert.deepEqual(leftWhenAnnounced, [['b'], []]);
  assert.deepEqual(collections, [COLLECTION, undefined]);
  assert.deepEqual(savedNextPages, [nextPages, undefined]);
});

test('a job saved but not removed is saved again and then removed', async (t) => {
  const { queue, drainer, saved } = setUp(t, { a: completed('a', 1) });
  queue.refusedRemovals.add('a');
  await drainer.run();
  assert.equal(queue.jobs.size, 1);

  queue.refusedRemovals.clear();
  await drainer.run();

  assert.deepEqual(saved, ['a', 'a']);
  assert.equal(queue.jobs.size, 0);
});

test('a completed job that holds no result is removed after its reason is logged', async (t) => {
  const { queue, drainer, saved, failures } = setUp(t, { a: { state: 'completed', finishedOn: 1 } });

  await drainer.run();

  assert.deepEqual(failures, ['a: The completed job holds no result']);
  assert.deepEqual(saved, []);
  assert.equal(queue.jobs.size, 0);
});

test('a failed job stays in the queue with its reason', async (t) => {
  const failed: FakeJob = { state: 'failed', finishedOn: 1, failedReason: 'Failed to load page' };
  const { queue, drainer, saved } = setUp(t, { broken: failed, a: completed('a', 2) });

  await drainer.start();

  assert.deepEqual([...queue.jobs], [['broken', failed]]);
  assert.deepEqual(saved, ['a']);
});

test('a refused job stays, the others go on, and it is tried again within a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { queue, drainer, saved, refused } = setUp(t, { a: completed('a', 1), b: completed('b', 2) });
  refused.add('a');

  await drainer.start();
  assert.deepEqual(saved, ['b']);
  assert.deepEqual([...queue.jobs.keys()], ['a']);

  refused.clear();
  t.mock.timers.tick(MINUTE);
  await settle();

  assert.deepEqual(saved, ['b', 'a']);
  assert.equal(queue.jobs.size, 0);
});

test('an outage ends the pass after three refused jobs and keeps them all', async (t) => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const { queue, drainer, refused } = setUp(t, Object.fromEntries(ids.map((id, index) => [id, completed(id, index)])));
  ids.forEach((id) => refused.add(id));

  await drainer.run();

  assert.deepEqual(queue.loaded, ['a', 'b', 'c']);
  assert.deepEqual([...queue.jobs.keys()], ids);
});

test('jobs stay in the queue while the page store is full', async (t) => {
  const { queue, drainer, pages, saved } = setUp(t, { a: completed('a', 1) });
  pages.isFull = true;
  await drainer.run();
  assert.deepEqual([saved, [...queue.jobs.keys()]], [[], ['a']]);

  pages.isFull = false;
  await drainer.run();

  assert.deepEqual(saved, ['a']);
});

test('events during a pass never save a job twice at once, and one more pass takes the new job', async (t) => {
  const running = new Set<string>();
  const saved: string[] = [];
  let mostAtOnce = 0;
  const { queue, drainer } = setUp(t, { a: completed('a', 1), b: completed('b', 2) }, async ({ jobId }) => {
    running.add(jobId);
    mostAtOnce = Math.max(mostAtOnce, running.size);
    if (jobId === 'a') {
      queue.jobs.set('c', completed('c', 3));
      drainer.request();
      drainer.request();
    }
    await settle();
    running.delete(jobId);
    saved.push(jobId);
  });

  await drainer.run();
  await drainer.run();

  assert.deepEqual(saved, ['a', 'b', 'c']);
  assert.equal(mostAtOnce, 1);
});

test('stopping waits for the job being saved and leaves the rest in the queue', async (t) => {
  let stopping: Promise<void> | undefined;
  const saved: string[] = [];
  const { queue, drainer } = setUp(t, { a: completed('a', 1), b: completed('b', 2) }, async ({ jobId }) => {
    stopping = drainer.stop();
    await settle();
    saved.push(jobId);
  });

  await drainer.run();
  await stopping;
  await drainer.run();

  assert.deepEqual(saved, ['a']);
  assert.deepEqual([...queue.jobs.keys()], ['b']);
});

test('a queue that cannot be read fails the start, and a later pass still runs', async (t) => {
  const { queue, drainer, saved } = setUp(t, { a: completed('a', 1) });
  const outage = new Error('invented Redis outage');
  const reads = t.mock.method(queue, 'getRanges', async () => { throw outage; });

  await assert.rejects(drainer.start(), outage);
  reads.mock.restore();
  await drainer.run();

  assert.deepEqual(saved, ['a']);
});

test('passes advert metadata when saving and routes result-less advert jobs to advertOutcomes', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const advert = { id: 'adv-7', requestedAt: '2026-01-01T00:00:00.000Z' };
  const savedAdverts: unknown[] = [];
  const searchFailures: string[] = [];
  const advertFailures: string[] = [];
  const queue = {
    getRanges: async () => ['with-html', 'no-result'],
    getJob: async (id: string) => ({
      data: { jobId: id, url: 'https://homes.invalid/advert/7', advert },
      returnvalue: id === 'with-html' ? completed(id, 1).returnvalue : undefined,
      remove: async () => {},
    }),
  };
  const drainer = new QueueDrainer(
    queue as unknown as DrainerParts[0],
    {
      isFull: false,
      save: async (_result, _collection, _nextPages, savedAdvert) => {
        savedAdverts.push(savedAdvert);
      },
    },
    { recordFailure: async ({ jobId }) => { searchFailures.push(jobId); } },
    () => {},
    { recordFailure: async ({ jobId }) => { advertFailures.push(jobId); } },
  );
  t.after(() => drainer.stop());

  await drainer.run();

  assert.deepEqual(savedAdverts, [advert]);
  assert.deepEqual(searchFailures, []);
  assert.deepEqual(advertFailures, ['no-result']);
});
