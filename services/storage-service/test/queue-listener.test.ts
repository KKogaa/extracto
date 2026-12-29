import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordFailedJob } from '../src/services/queue-listener.service';

const makeDeps = () => {
  const outcomeCalls: unknown[] = [];
  const advertCalls: unknown[] = [];
  const pageCalls: unknown[] = [];
  let announced = 0;
  return {
    outcomeCalls,
    advertCalls,
    pageCalls,
    announced: () => announced,
    deps: {
      outcomes: { recordFailure: async (...args: unknown[]) => { outcomeCalls.push(args); } },
      advertOutcomes: { recordFailure: async (...args: unknown[]) => { advertCalls.push(args); } },
      pages: { saveFailure: async (...args: unknown[]) => { pageCalls.push(args); } },
      onPageSaved: () => { announced++; },
    },
  };
};

test('routes failed advert jobs to advertOutcomes with statusCode and skips search stores', async () => {
  const { deps, outcomeCalls, advertCalls, pageCalls, announced } = makeDeps();
  const advert = { id: 'adv-9', requestedAt: '2026-01-01T00:00:00.000Z' };
  const data = { jobId: 'advert-1', url: 'https://roomver.com/aquilerhabitaciones/9', advert };

  await recordFailedJob('advert-1', { data, progress: { statusCode: 403 } }, 'forbidden', deps);

  assert.deepEqual(advertCalls, [[data, 'forbidden', 403]]);
  assert.deepEqual(outcomeCalls, []);
  assert.deepEqual(pageCalls, []);
  assert.equal(announced(), 0);
});

test('routes failed paginated search jobs to raw page store and plain failures to outcomes', async () => {
  const { deps, outcomeCalls, advertCalls, pageCalls, announced } = makeDeps();
  const collection = { search: 'https://homes.invalid/s', startedAt: '2026-01-01T00:00:00.000Z', page: 1, pages: 2 };
  const nextPages = [{ url: 'https://homes.invalid/s?page=2', collection: { ...collection, page: 2 } }];
  const paginated = { jobId: 'search-1', url: 'https://homes.invalid/s', collection, nextPages };
  const plain = { jobId: 'plain-1', url: 'https://homes.invalid/p' };

  await recordFailedJob('search-1', { data: paginated, progress: { statusCode: 504 } }, 'timeout', deps);
  await recordFailedJob('plain-1', { data: plain }, 'boom', deps);

  assert.deepEqual(advertCalls, []);
  assert.deepEqual(pageCalls, [[paginated, 'timeout', 504]]);
  assert.equal(announced(), 1);
  assert.deepEqual(outcomeCalls, [[plain, 'boom', undefined]]);
});
