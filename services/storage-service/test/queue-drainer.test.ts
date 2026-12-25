import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { QueueDrainer } from '../src/services/queue-drainer';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProductStore } from '../src/turso/product-store';
import type { CollectionPage, FetchResult } from '../src/types';

const SEARCH = 'https://urbania.pe/buscar/alquiler-de-departamentos-en-valle-inventado--ciudad-ficticia--ciudad-ficticia';
const CARDS = readFileSync(join(__dirname, 'fixtures', 'property-search-cards.html'), 'utf-8');
const MINUTE = 60_000;
const day = (number: number) => new Date(Date.UTC(2026, 0, number));

interface FakeJob {
  state: 'completed' | 'failed';
  finishedOn: number;
  returnvalue?: FetchResult;
  failedReason?: string;
  collection?: CollectionPage;
}

const page = (id: string, facts: Partial<FetchResult> = {}): FetchResult => ({
  jobId: id,
  url: SEARCH,
  html: CARDS,
  statusCode: 200,
  fetchedAt: day(1),
  ...facts,
});
const completed = (id: string, finishedOn: number, facts?: Partial<FetchResult>): FakeJob => ({
  state: 'completed',
  finishedOn,
  returnvalue: page(id, facts),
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
        data: { jobId: id, url: SEARCH, collection: job.collection },
        returnvalue: job.returnvalue,
        remove: async () => {
          if (this.refusedRemovals.has(id)) throw new Error('invented Redis outage');
          this.jobs.delete(id);
        },
      }
    );
  }
}

function drainerOf(queue: FakeQueue, outcomes: Pick<JobOutcomeService, 'recordFetched' | 'recordFailure'>) {
  return new QueueDrainer(queue as unknown as ConstructorParameters<typeof QueueDrainer>[0], outcomes);
}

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

function setUp(t: TestContext, jobs?: Record<string, FakeJob>) {
  const logged = silence(t);
  const queue = new FakeQueue(jobs);
  const stored: string[] = [];
  const failures: string[] = [];
  const refused = new Set<string>();
  const drainer = drainerOf(queue, {
    recordFetched: async ({ jobId }) => {
      if (refused.has(jobId)) throw new Error('invented Turso outage');
      stored.push(jobId);
    },
    recordFailure: async ({ jobId }, reason) => {
      failures.push(`${jobId}: ${reason}`);
    },
  });
  t.after(() => drainer.stop());
  return { ...logged, queue, drainer, stored, failures, refused };
}

async function setUpTurso(t: TestContext, jobs: Record<string, FakeJob>) {
  const logged = silence(t);
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const queue = new FakeQueue(jobs);
  const restart = () => {
    const stores = [new TursoProductStore(client), new TursoHomeStore(client), new TursoCollectionStore(client)] as const;
    const drainer = drainerOf(queue, new JobOutcomeService(...stores));
    t.after(() => drainer.stop());
    return drainer;
  };
  const rowsOf = async (table: string) => (await client.execute(`SELECT * FROM ${table}`)).rows.map((row) => ({ ...row }));
  const rows = async () => ({
    homes: await rowsOf('homes'),
    links: await rowsOf('home_sources'),
    prices: await rowsOf('home_prices'),
  });
  return { ...logged, queue, restart, rows, rowsOf };
}

test('jobs that completed while the service was stopped are stored and removed at start', async (t) => {
  const { queue, restart, rows } = await setUpTurso(t, { a: completed('a', 1) });

  await restart().start();

  assert.equal((await rows()).links.length, 2);
  assert.equal(queue.jobs.size, 0);
});

test('three complete collections drained at start mark a missing listing inactive', async (t) => {
  const { queue, restart, rows, rowsOf } = await setUpTurso(t, { a: completed('a', 1) });
  await restart().drain();
  const oneCard = CARDS.replaceAll('900000002', '900000001');
  const firstPage = `${CARDS.replaceAll('90000000', '90000001')}<a href="?page=2">2</a>`;
  const addRun = (number: number, html: string) =>
    [firstPage, html, html].forEach((pageHtml, index) =>
      queue.jobs.set(`run-${number}-${index}`, {
        ...completed(`run-${number}-${index}`, number, { html: pageHtml, fetchedAt: day(number) }),
        collection: { search: SEARCH, startedAt: day(number).toISOString(), page: index + 1, pages: 3, pageParam: 'page' },
      }),
    );
  addRun(2, CARDS);
  [3, 4, 5].forEach((number) => addRun(number, oneCard));

  await restart().start();

  assert.deepEqual((await rowsOf('collections')).map(({ state }) => state), Array(4).fill('complete'));
  assert.deepEqual((await rows()).links.map(({ listing_id, active }) => [listing_id, active]), [
    ['900000001', 1],
    ['900000002', 0],
    ['900000011', 1],
    ['900000012', 1],
  ]);
});

test('a job stored but not removed changes nothing when it is processed again', async (t) => {
  const { queue, restart, rows } = await setUpTurso(t, { a: completed('a', 1) });
  queue.refusedRemovals.add('a');
  await restart().drain();
  const before = await rows();
  assert.equal(queue.jobs.size, 1);

  queue.refusedRemovals.clear();
  await restart().drain();

  assert.equal(before.links.length, 2);
  assert.deepEqual(await rows(), before);
  assert.equal(queue.jobs.size, 0);
});

test('a completed job with no usable record is removed after its reason is logged', async (t) => {
  const { queue, outcomes, restart, rows } = await setUpTurso(t, { a: completed('a', 1, { html: '<p>nothing here</p>' }) });

  await restart().drain();

  const [outcome] = outcomes();
  assert.equal(outcome.jobId, 'a');
  assert.equal(outcome.state, 'needs_review');
  assert.match(outcome.reason, /No listings extracted/);
  assert.deepEqual((await rows()).links, []);
  assert.equal(queue.jobs.size, 0);
});

test('a completed job that holds no result is removed after its reason is logged', async (t) => {
  const { queue, drainer, stored, failures } = setUp(t, { a: { state: 'completed', finishedOn: 1 } });

  await drainer.drain();

  assert.deepEqual(failures, ['a: The completed job holds no result']);
  assert.deepEqual(stored, []);
  assert.equal(queue.jobs.size, 0);
});

test('a failed job stays in the queue with its reason', async (t) => {
  const failed: FakeJob = { state: 'failed', finishedOn: 1, failedReason: 'Failed to load page' };
  const { queue, drainer, stored } = setUp(t, { broken: failed, a: completed('a', 2) });

  await drainer.start();

  assert.deepEqual([...queue.jobs], [['broken', failed]]);
  assert.deepEqual(stored, ['a']);
});

test('jobs are stored oldest first', async (t) => {
  const { drainer, stored } = setUp(t, { new: completed('new', 3), old: completed('old', 1), mid: completed('mid', 2) });

  await drainer.drain();

  assert.deepEqual(stored, ['old', 'mid', 'new']);
});

test('a refused job stays, the others go on, and it is tried again within a minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { queue, drainer, stored, refused } = setUp(t, { a: completed('a', 1), b: completed('b', 2) });
  refused.add('a');

  await drainer.start();
  assert.deepEqual(stored, ['b']);
  assert.deepEqual([...queue.jobs.keys()], ['a']);

  refused.clear();
  t.mock.timers.tick(MINUTE);
  await settle();

  assert.deepEqual(stored, ['b', 'a']);
  assert.equal(queue.jobs.size, 0);
});

test('events during a pass never process a job twice at once, and one more pass takes the new job', async (t) => {
  silence(t);
  const queue = new FakeQueue({ a: completed('a', 1), b: completed('b', 2) });
  const running = new Set<string>();
  const stored: string[] = [];
  let mostAtOnce = 0;
  const drainer = drainerOf(queue, {
    recordFetched: async ({ jobId }) => {
      running.add(jobId);
      mostAtOnce = Math.max(mostAtOnce, running.size);
      if (jobId === 'a') {
        queue.jobs.set('c', completed('c', 3));
        drainer.requestDrain();
        drainer.requestDrain();
      }
      await settle();
      running.delete(jobId);
      stored.push(jobId);
    },
    recordFailure: async () => {},
  });

  await drainer.drain();
  await drainer.drain();

  assert.deepEqual(stored, ['a', 'b', 'c']);
  assert.equal(mostAtOnce, 1);
});

test('stopping waits for the job being stored and leaves the rest in the queue', async (t) => {
  silence(t);
  const queue = new FakeQueue({ a: completed('a', 1), b: completed('b', 2) });
  let stopping: Promise<void> | undefined;
  const stored: string[] = [];
  const drainer = drainerOf(queue, {
    recordFetched: async ({ jobId }) => {
      stopping = drainer.stop();
      await settle();
      stored.push(jobId);
    },
    recordFailure: async () => {},
  });

  await drainer.drain();
  await stopping;
  await drainer.drain();

  assert.deepEqual(stored, ['a']);
  assert.deepEqual([...queue.jobs.keys()], ['b']);
});

test('a queue that cannot be read fails the start, and a later pass still runs', async (t) => {
  const { queue, drainer, stored } = setUp(t, { a: completed('a', 1) });
  const outage = new Error('invented Redis outage');
  const reads = t.mock.method(queue, 'getRanges', async () => { throw outage; });

  await assert.rejects(drainer.start(), outage);
  reads.mock.restore();
  await drainer.drain();

  assert.deepEqual(stored, ['a']);
});
