import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import { test, TestContext } from 'node:test';
import { startPermissionCheck } from '../src/permissions/permission-check';
import type { PermittedDates } from '../src/permissions/permitted-dates';

const MINUTE = 60_000;
const SEARCH = 'https://one.example.test/rentals';
const NEW_SEARCH = 'https://one.example.test/rentals/new';
const RECORD = {
  source: 'one.example.test',
  collect: ['/rentals'],
  startDate: '2026-01-01',
  endDate: '2026-12-31',
};
const range = (search: string, endsOn = RECORD.endDate) => ({ search, startsOn: RECORD.startDate, endsOn });

function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const lines: string[] = [];
  const keep = (...parts: unknown[]) => {
    const line = parts.join(' ');
    const isNodeWarning = line.startsWith('(node:');
    if (!isNodeWarning) lines.push(line);
  };
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'error', keep);

  const folder = mkdtempSync(join(tmpdir(), 'permission-check-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'permissions.json');
  const writeRecords = (...records: object[]) => writeFileSync(path, JSON.stringify(records));

  const table = { searches: [SEARCH], dates: [] as PermittedDates[] };
  const read = t.mock.fn(async () => ({ ...table }));
  const replace = t.mock.fn(async (dates: PermittedDates[]) => {
    table.dates = dates;
  });
  const start = () => startPermissionCheck({ read, replace }, path, MINUTE);
  const nextMinute = async () => {
    t.mock.timers.tick(MINUTE);
    await settle();
  };
  return { lines, folder, path, writeRecords, table, read, replace, start, nextMinute };
}

test('the dates are written at the start, and not again while nothing changes', async (t) => {
  const { writeRecords, table, read, replace, start, nextMinute, lines } = setUp(t);
  writeRecords(RECORD);

  await start();
  await nextMinute();
  await nextMinute();

  assert.deepEqual(table.dates, [range(SEARCH)]);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(replace.mock.callCount(), 1);
  assert.deepEqual(lines, ['Permission dates in Turso replaced: 0 before, 1 now']);
});

test('dates that are already right are not written at the start', async (t) => {
  const { writeRecords, table, replace, start } = setUp(t);
  writeRecords(RECORD);
  table.dates = [range(SEARCH)];

  await start();

  assert.equal(replace.mock.callCount(), 0);
});

test('a withdrawal shortens the dates at the next check', async (t) => {
  const { writeRecords, table, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  await start();

  writeRecords({ ...RECORD, withdrawnDate: '2026-06-15' });
  await nextMinute();

  assert.deepEqual(table.dates, [range(SEARCH, '2026-06-14')]);
});

test('a new search has its dates at the next check', async (t) => {
  const { writeRecords, table, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  await start();

  table.searches = [SEARCH, NEW_SEARCH];
  await nextMinute();

  assert.deepEqual(table.dates, [range(SEARCH), range(NEW_SEARCH)]);
});

test('an invalid file empties the table, says why once, and is read again when it is repaired', async (t) => {
  const { writeRecords, table, start, nextMinute, lines, folder } = setUp(t);
  writeRecords(RECORD);
  await start();

  writeRecords({ ...RECORD, contact: 'invented contact' });
  await nextMinute();
  await nextMinute();
  assert.deepEqual(table.dates, []);

  writeRecords(RECORD);
  await nextMinute();
  assert.deepEqual(table.dates, [range(SEARCH)]);
  assert.deepEqual(lines, [
    'Permission dates in Turso replaced: 0 before, 1 now',
    'No search is permitted in Turso: the file is not a list of valid permission records',
    'Permission dates in Turso replaced: 1 before, 0 now',
    'Permission dates in Turso replaced: 0 before, 1 now',
  ]);
  assert.ok(!lines.some((line) => line.includes(folder)));
});

test('a missing file empties the table', async (t) => {
  const { table, start, lines } = setUp(t);
  table.dates = [range(SEARCH)];

  await start();

  assert.deepEqual(table.dates, []);
  assert.equal(lines[0], 'No search is permitted in Turso: the file is missing');
});

test('when Turso is down the next check tries again', async (t) => {
  const { writeRecords, table, read, replace, start, nextMinute, lines } = setUp(t);
  writeRecords(RECORD);
  read.mock.mockImplementationOnce(() => Promise.reject(new Error('invented read failure')), 0);
  replace.mock.mockImplementationOnce(() => Promise.reject(new Error('invented write failure')), 0);

  await start();
  await nextMinute();
  assert.deepEqual(table.dates, []);
  await nextMinute();

  assert.deepEqual(table.dates, [range(SEARCH)]);
  assert.deepEqual(lines, [
    'Permission check failed, the next one tries again: Error: invented read failure',
    'Permission check failed, the next one tries again: Error: invented write failure',
    'Permission dates in Turso replaced: 0 before, 1 now',
  ]);
});

test('a slow check never overlaps the next one', async (t) => {
  const { writeRecords, table, read, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  const slow = Promise.withResolvers<typeof table>();
  read.mock.mockImplementationOnce(() => slow.promise, 0);

  const first = start();
  await nextMinute();
  assert.equal(read.mock.callCount(), 1);

  slow.resolve({ ...table });
  await first;
  await settle();
  assert.equal(read.mock.callCount(), 2);
});
