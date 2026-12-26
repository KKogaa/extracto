import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { logPagesWaitingOverADay } from '../src/raw-pages/waiting-log';

function watchLog(t: TestContext) {
  const lines: string[] = [];
  const keep = (...parts: unknown[]) => void lines.push(parts.join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'error', keep);
  return lines;
}

test('the log says how many pages have waited for more than a day', async (t) => {
  const lines = watchLog(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 3) });
  const countWaiting = t.mock.fn(async (_fetchedBefore: Date) => 4);

  await logPagesWaitingOverADay({ countWaiting });

  assert.deepEqual(countWaiting.mock.calls[0].arguments, [new Date(Date.UTC(2026, 0, 2))]);
  assert.deepEqual(lines, ['Raw pages waiting for more than a day: 4']);
});

test('a failed count is logged and does not reach the caller', async (t) => {
  const lines = watchLog(t);

  await logPagesWaitingOverADay({ countWaiting: () => Promise.reject(new Error('invented outage')) });

  assert.deepEqual(lines, ['Failed to count the waiting raw pages: Error: invented outage']);
});
