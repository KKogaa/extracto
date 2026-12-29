import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchJobIdentity } from '../src/services/fetch-job';

const page = {
  search: 'https://listings.test/search',
  startedAt: '2026-01-02T03:04:05.000Z',
  page: 2,
  pages: 3,
};

test('a page is tried three times, a minute apart', () => {
  const { options } = fetchJobIdentity(page);

  assert.equal(options.attempts, 3);
  assert.deepEqual(options.backoff, { type: 'fixed', delay: 60_000 });
});

test('submitting the same page of a run again names the same job, without the colons BullMQ refuses', () => {
  const { jobId, options } = fetchJobIdentity(page);

  assert.equal(fetchJobIdentity({ ...page }).jobId, jobId);
  assert.equal(options.jobId, jobId);
  assert.doesNotMatch(jobId, /:/);
});

test('another page, run or search is another job', () => {
  const others = [
    { ...page, page: 3 },
    { ...page, startedAt: '2026-01-03T03:04:05.000Z' },
    { ...page, search: 'https://listings.test/other' },
  ];

  assert.equal(new Set([page, ...others].map((each) => fetchJobIdentity(each).jobId)).size, 4);
});

test('a page of no run is a new job every time', () => {
  const [first, second] = [fetchJobIdentity(), fetchJobIdentity()];

  assert.notEqual(first.jobId, second.jobId);
  assert.equal(first.options.jobId, undefined);
});

test('an advert page has a stable hashed id and runs once without retries', () => {
  const url = 'https://listings.test/advert/42';
  const advert = { id: '42', requestedAt: '2026-01-02T03:04:05.000Z' };
  const first = fetchJobIdentity(undefined, advert, url);
  const second = fetchJobIdentity(undefined, { ...advert }, url);

  assert.match(first.jobId, /^advert-[0-9a-f]{64}$/);
  assert.equal(first.jobId, second.jobId);
  assert.equal(first.options.jobId, first.jobId);
  assert.equal(first.options.attempts, 1);
  assert.equal(first.options.backoff, undefined);

  const otherUrl = fetchJobIdentity(undefined, advert, 'https://listings.test/advert/43');
  const otherTime = fetchJobIdentity(undefined, { ...advert, requestedAt: '2026-01-02T03:05:05.000Z' }, url);
  assert.notEqual(otherUrl.jobId, first.jobId);
  assert.notEqual(otherTime.jobId, first.jobId);
  assert.throws(() => fetchJobIdentity(undefined, advert), /Advert job requires url/);
});
