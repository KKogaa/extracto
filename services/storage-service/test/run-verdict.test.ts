import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeRun, shortReason, type RunSummary } from '../src/services/run-verdict';

const LIMITS = { failedShare: 0.5, newHomesShare: 0.2, minEarlierRuns: 3, minMedianNewHomes: 10 };
const run = (failed: number, missing = 0, newHomes = 50): RunSummary => ({
  site: 'one.example.test',
  startedAt: '2026-01-01T00:00:00.000Z',
  pages: { expected: 10, read: 10 - failed - missing, failed, missing },
  listingsSaved: 100,
  newHomes,
});

test('half of the pages failed or missing flags the run with the most common reason', () => {
  const problems = [
    { reason: 'page 1: The site answered with HTTP status 403', pages: 1 },
    { reason: 'page 2: page.goto: Timeout 30000ms exceeded', pages: 2 },
    { reason: 'page 3: page.goto: Timeout 30000ms exceeded', pages: 2 },
  ];

  assert.deepEqual(judgeRun(run(4, 1), problems, [], LIMITS), [{ kind: 'mostly_failed', reason: 'the page timed out' }]);
  assert.deepEqual(judgeRun(run(4), problems, [], LIMITS), []);
});

test('less than a fifth of the median of three earlier runs flags the run', () => {
  const earlier = [40, 60, 50];

  assert.deepEqual(judgeRun(run(0, 0, 9), [], earlier, LIMITS), [{ kind: 'few_new_homes', median: 50 }]);
  assert.deepEqual(judgeRun(run(0, 0, 10), [], earlier, LIMITS), []);
  assert.deepEqual(judgeRun(run(0, 0, 0), [], [40, 60], LIMITS), []);
});

test('a site whose median is below ten is only judged by failures', () => {
  assert.deepEqual(judgeRun(run(0, 0, 0), [], [9, 9, 9, 30], LIMITS), []);
});

test('a reason never carries the text it came from', () => {
  assert.equal(shortReason('page 2: net error at https://one.example.test/av-invented-123'), 'another problem');
  assert.equal(shortReason('page 4 was not accepted: invented text'), 'a next page was not accepted');
  assert.equal(shortReason('page 1: The site answered with HTTP status 429'), 'the site answered with HTTP status 429');
});
