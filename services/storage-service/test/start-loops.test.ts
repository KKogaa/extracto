import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { startLoops } from '../src/start-loops';

function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const steps: string[] = [];
  const step = (name: string) => async () => void steps.push(name);
  const rawPages = {
    isFull: false,
    prepare: step('prepare'),
    deleteOverLimit: async () => {
      steps.push('size check');
      return 0;
    },
  };
  const start = () => startLoops(rawPages, 1_000, { start: () => void steps.push('processor') }, { start: step('queue') });
  return { steps, rawPages, start };
}

test('the store is prepared and its size checked before the first page or job is taken', async (t) => {
  const { steps, start } = setUp(t);

  await start();

  assert.deepEqual(steps, ['prepare', 'size check', 'processor', 'queue']);
});

test('a refused expiry reaches the caller and nothing is taken', async (t) => {
  const { steps, rawPages, start } = setUp(t);
  const refusal = new Error('Raw page expiry failed: MongoServerError Unauthorized');
  rawPages.prepare = () => Promise.reject(refusal);

  await assert.rejects(start(), refusal);

  assert.deepEqual(steps, []);
});
