import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { startSizeCheck } from '../src/raw-pages/size-check';

const HOUR = 60 * 60 * 1000;

function watchLog(t: TestContext) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const lines: string[] = [];
  const keep = (...parts: unknown[]) => void lines.push(parts.join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'warn', keep);
  t.mock.method(console, 'error', keep);
  return lines;
}

test('the size is checked at the start and then every interval', async (t) => {
  const lines = watchLog(t);
  const deleteOverLimit = t.mock.fn(async () => 0);

  await startSizeCheck({ deleteOverLimit, isFull: false }, HOUR);
  assert.equal(deleteOverLimit.mock.callCount(), 1);
  t.mock.timers.tick(2 * HOUR);

  assert.equal(deleteOverLimit.mock.callCount(), 3);
  assert.deepEqual(lines, []);
});

test('the log says how many pages were deleted', async (t) => {
  const lines = watchLog(t);

  await startSizeCheck({ deleteOverLimit: async () => 7, isFull: false }, HOUR);

  assert.deepEqual(lines, ['Raw pages over the size limit: deleted the 7 oldest processed']);
});

test('the log says that the store is full', async (t) => {
  const lines = watchLog(t);

  await startSizeCheck({ deleteOverLimit: async () => 0, isFull: true }, HOUR);

  assert.deepEqual(lines, [
    'Raw page store is full: only waiting pages are left, and the size limit never deletes those',
  ]);
});

test('a failed check is logged and the next one still runs', async (t) => {
  const lines = watchLog(t);
  const deleteOverLimit = t.mock.fn(() => Promise.reject(new Error('invented failure')));

  await startSizeCheck({ deleteOverLimit, isFull: false }, HOUR);
  t.mock.timers.tick(HOUR);

  assert.deepEqual(lines, ['Raw page size check failed: Error: invented failure']);
  assert.equal(deleteOverLimit.mock.callCount(), 2);
});
