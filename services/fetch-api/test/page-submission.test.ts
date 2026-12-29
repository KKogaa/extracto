import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submitPage } from '../src/services/page-submission';

const DAY_SECONDS = 24 * 60 * 60;

const page = {
  url: 'https://listings.test/search?page=2',
  collection: { search: 'https://listings.test/search', startedAt: '2026-01-02T05:00:00.000Z', page: 2, pages: 3 },
};

const fakeRedis = () => {
  const jobs = new Map<string, unknown>();
  const markers = new Map<string, number>();
  const added: unknown[] = [];
  const queue = {
    add: async (_name: string, data: { url: string }, options: { jobId?: string }) => {
      const id = options.jobId ?? String(added.length + 1);
      if (!jobs.has(id)) {
        jobs.set(id, data);
        added.push(data);
      }
      return { id };
    },
  };
  const submittedPages = {
    exists: async (key: string) => Number(markers.has(key)),
    set: async (key: string, _value: number, _unit: 'EX', seconds: number) => markers.set(key, seconds),
  };
  const submit = (data: Parameters<typeof submitPage>[2]) => submitPage(queue as never, submittedPages, data);
  return { jobs, markers, added, queue, submit };
};

test('a page of a run is queued under its own id and remembered for a day', async () => {
  const { added, markers, submit } = fakeRedis();

  const { jobId, status } = await submit(page);

  assert.equal(status, 'queued');
  assert.deepEqual(added, [{ ...page, jobId }]);
  assert.deepEqual([...markers], [[`extracto:submitted:${jobId}`, DAY_SECONDS]]);
});

test('the same page is not queued again after its job was removed', async () => {
  const { added, jobs, submit } = fakeRedis();
  const first = await submit(page);
  jobs.clear();

  assert.deepEqual(await submit(page), { jobId: first.jobId, status: 'already_submitted' });
  assert.equal(added.length, 1);
});

test('another run or another page is queued', async () => {
  const { added, submit } = fakeRedis();
  const { collection } = page;

  await submit(page);
  await submit({ ...page, collection: { ...collection, startedAt: '2026-01-03T05:00:00.000Z' } });
  await submit({ ...page, collection: { ...collection, page: 3 } });

  assert.equal(added.length, 3);
});

test('a page that could not be queued is not remembered, so the next try queues it', async (t) => {
  const { added, markers, queue, submit } = fakeRedis();
  t.mock.method(queue, 'add', async () => Promise.reject(new Error('Redis is down')), { times: 1 });

  await assert.rejects(submit(page), /Redis is down/);
  assert.equal(markers.size, 0);

  assert.equal((await submit(page)).status, 'queued');
  assert.equal(added.length, 1);
});

test('a page of no run is always queued', async () => {
  const { added, markers, submit } = fakeRedis();
  const { url } = page;

  assert.deepEqual(await submit({ url }), { jobId: '1', status: 'queued' });
  assert.deepEqual(await submit({ url }), { jobId: '2', status: 'queued' });
  assert.equal(added.length, 2);
  assert.equal(markers.size, 0);
});

test('an advert page is queued under its advert id and not queued twice for the same request time', async () => {
  const { added, jobs, markers, submit } = fakeRedis();
  const advertPage = {
    url: 'https://listings.test/advert/7',
    advert: { id: '7', requestedAt: '2026-01-02T05:00:00.000Z' },
  };

  const first = await submit(advertPage);
  assert.equal(first.status, 'queued');
  assert.match(String(first.jobId), /^advert-[0-9a-f]{64}$/);
  assert.equal(markers.size, 1);

  jobs.clear();
  assert.deepEqual(await submit(advertPage), { jobId: first.jobId, status: 'already_submitted' });
  assert.equal(added.length, 1);
});
