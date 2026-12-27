import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastDueTime } from '../src/services/due-time';

const LIMA = 'America/Lima';
const dueAt = (expression: string, now: string, timezone = LIMA) => lastDueTime(expression, timezone, new Date(now)).toISOString();

test('a run is due at its exact start instant', () => {
  assert.equal(dueAt('0 0 * * *', '2026-01-02T05:00:00.000Z'), '2026-01-02T05:00:00.000Z');
});

test('one millisecond before its start, the last run is the one of the day before', () => {
  assert.equal(dueAt('0 0 * * *', '2026-01-02T04:59:59.999Z'), '2026-01-01T05:00:00.000Z');
});

test('any moment after the start names the same run', () => {
  assert.equal(dueAt('0 0 * * *', '2026-01-02T05:00:07.123Z'), '2026-01-02T05:00:00.000Z');
  assert.equal(dueAt('0 0 * * *', '2026-01-02T06:30:00.000Z'), '2026-01-02T05:00:00.000Z');
});

test('a plan that runs twice a day is due at the latest of its two times', () => {
  assert.equal(dueAt('15 9,21 * * *', '2026-01-02T15:00:00.000Z'), '2026-01-02T14:15:00.000Z');
  assert.equal(dueAt('15 9,21 * * *', '2026-01-03T03:00:00.000Z'), '2026-01-03T02:15:00.000Z');
});

test('a weekly plan is due on its most recent matching day', () => {
  assert.equal(dueAt('0 18 * * 1,4', '2026-01-02T15:00:00.000Z'), '2026-01-01T23:00:00.000Z');
  assert.equal(dueAt('0 18 * * 1,4', '2026-01-05T23:00:00.000Z'), '2026-01-05T23:00:00.000Z');
});

test('the time of a plan is read in its time zone', () => {
  assert.equal(dueAt('0 5 * * *', '2026-01-02T12:00:00.000Z'), '2026-01-02T10:00:00.000Z');
  assert.equal(dueAt('0 5 * * *', '2026-01-02T12:00:00.000Z', 'UTC'), '2026-01-02T05:00:00.000Z');
});
