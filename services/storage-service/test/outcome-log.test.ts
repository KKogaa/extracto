import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { logJobOutcome, type JobOutcome } from '../src/services/outcome-log';

const outcome: JobOutcome = {
  jobId: 'invented-job',
  url: 'https://shop.example.test/list',
  state: 'completed',
  reason: null,
  statusCode: 200,
  saved: 2,
  rejections: [{ reason: 'no name', count: 1 }],
};

function linesOf(t: TestContext, logged: JobOutcome): string[] {
  const log = t.mock.method(console, 'log', () => {});
  logJobOutcome(logged);
  return log.mock.calls.map(({ arguments: [line] }) => String(line));
}

test('an outcome is one JSON line with every field', (t) => {
  const [line, ...others] = linesOf(t, outcome);

  assert.deepEqual(others, []);
  assert.doesNotMatch(line, /\n/);
  assert.deepEqual(JSON.parse(line), { event: 'job_outcome', ...outcome });
});

test('an unknown status code and reason are stated as null', (t) => {
  const [line] = linesOf(t, { ...outcome, statusCode: null });

  assert.match(line, /"reason":null,"statusCode":null/);
});

test('page content never reaches the line', (t) => {
  const page = { ...outcome, html: '<p>Invented page</p>', extractedData: { data: 'Invented page' } };
  const reason = 'Step 1 of 2 (click) failed: Timeout\nCall log:\n  - resolved to <a>Invented page</a>';

  const [line] = linesOf(t, { ...page, state: 'failed', reason });

  assert.doesNotMatch(line, /Invented page/);
  assert.equal(JSON.parse(line).reason, 'Step 1 of 2 (click) failed: Timeout');
});
