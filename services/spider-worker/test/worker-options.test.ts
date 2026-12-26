import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONFIG } from '../src/config';
import { buildWorkerOptions } from '../src/services/worker-options';

test('worker options apply the queue-wide limiter of 3 pages per 8 seconds', () => {
  const connection = { host: 'redis.test', port: 6379 };

  const options = buildWorkerOptions(connection, CONFIG.queue);

  assert.deepEqual(options.limiter, { max: 3, duration: 8_000 });
  assert.equal(options.autorun, false);
  assert.equal(options.concurrency, CONFIG.queue.concurrency);
  assert.deepEqual(options.removeOnComplete, { count: -1 });
  assert.deepEqual(options.removeOnFail, { count: CONFIG.queue.keepFailedJobs });
});
