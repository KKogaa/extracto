import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import { test, TestContext } from 'node:test';
import { PermissionCheck } from '../src/permissions/permission-check';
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

  const table = {
    searches: [SEARCH],
    dates: [] as PermittedDates[],
    photoDates: [] as PermittedDates[],
    copyDates: [] as PermittedDates[],
    cacheDirty: false,
  };
  const read = t.mock.fn(async () => ({ ...table, today: clock.today }));
  const replace = t.mock.fn(async (dates: PermittedDates[], photoDates: PermittedDates[], copyDates: PermittedDates[]) => {
    table.dates = dates;
    table.photoDates = photoDates;
    table.copyDates = copyDates;
    table.cacheDirty = false;
  });
  const rebuildCache = t.mock.fn(async () => {
    table.cacheDirty = false;
  });
  const purge = t.mock.fn(async (_today: string) => 0);
  const clock = { today: '2026-06-10' };
  const now = () => new Date(`${clock.today}T12:00:00.000Z`);
  const check = new PermissionCheck({ read, replace, rebuildCache }, [{ purge }], path, now);
  const start = async () => {
    check.start();
    await settle();
  };
  const nextMinute = async () => {
    t.mock.timers.tick(MINUTE);
    await settle();
  };
  return { lines, folder, path, writeRecords, table, read, replace, rebuildCache, purge, clock, check, start, nextMinute };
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
    'The permission dates in Turso are checked again within a minute: Error: invented read failure',
    'The permission dates in Turso are checked again within a minute: Error: invented write failure',
    'Permission dates in Turso replaced: 0 before, 1 now',
  ]);
});

test('a stopped check does not read or write again', async (t) => {
  const { writeRecords, read, check, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  await start();

  await check.stop();
  await nextMinute();

  assert.equal(read.mock.callCount(), 1);
});

const WITH_PHOTOS = { ...RECORD, photos: true };

test('photo dates are written only for a record that allows photos', async (t) => {
  const { writeRecords, table, start, nextMinute, lines } = setUp(t);
  writeRecords(RECORD);
  await start();
  assert.deepEqual(table.photoDates, []);

  writeRecords(WITH_PHOTOS);
  await nextMinute();

  assert.deepEqual([table.dates, table.photoDates], [[range(SEARCH)], [range(SEARCH)]]);
  assert.deepEqual(lines, [
    'Permission dates in Turso replaced: 0 before, 1 now',
    'Photo dates in Turso replaced: 0 before, 1 now',
  ]);
});

test('photo copy dates are written only for a record that allows copies, and leave with it', async (t) => {
  const { writeRecords, table, replace, start, nextMinute, lines } = setUp(t);
  writeRecords(WITH_PHOTOS);
  await start();
  assert.deepEqual(table.copyDates, []);

  writeRecords({ ...WITH_PHOTOS, photoCopies: true });
  await nextMinute();
  await nextMinute();
  assert.deepEqual([table.photoDates, table.copyDates], [[range(SEARCH)], [range(SEARCH)]]);
  assert.equal(replace.mock.callCount(), 2);

  writeRecords(WITH_PHOTOS);
  await nextMinute();
  assert.deepEqual([table.photoDates, table.copyDates], [[range(SEARCH)], []]);
  assert.deepEqual(lines.slice(2), [
    'Photo copy dates in Turso replaced: 0 before, 1 now',
    'Photo copy dates in Turso replaced: 1 before, 0 now',
  ]);
});

test('the photos are purged at the start and once after a withdrawal, and the search dates stay', async (t) => {
  const { writeRecords, table, purge, start, nextMinute, lines } = setUp(t);
  writeRecords(WITH_PHOTOS);
  await start();
  await nextMinute();
  assert.equal(purge.mock.callCount(), 1);

  purge.mock.mockImplementationOnce(async () => 7);
  writeRecords(RECORD);
  await nextMinute();
  await nextMinute();

  assert.equal(purge.mock.callCount(), 2);
  assert.deepEqual([table.dates, table.photoDates], [[range(SEARCH)], []]);
  assert.equal(lines.at(-1), 'Photo addresses deleted because their permission ended: 7');
});

test('the photos are purged when the last allowed day has passed', async (t) => {
  const { writeRecords, purge, clock, start, nextMinute } = setUp(t);
  writeRecords(WITH_PHOTOS);
  clock.today = RECORD.endDate;
  await start();

  clock.today = '2027-01-01';
  await nextMinute();
  await nextMinute();

  assert.equal(purge.mock.callCount(), 2);
  assert.equal(purge.mock.calls[1].arguments[0], clock.today);
});

test('a purge that fails is tried again at the next check', async (t) => {
  const { writeRecords, purge, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  purge.mock.mockImplementationOnce(() => Promise.reject(new Error('invented purge failure')), 0);

  await start();
  await nextMinute();
  await nextMinute();

  assert.equal(purge.mock.callCount(), 2);
});

test('a missing file hides the photos but deletes none', async (t) => {
  const { table, purge, start } = setUp(t);
  table.photoDates = [range(SEARCH)];

  await start();

  assert.deepEqual(table.photoDates, []);
  assert.equal(purge.mock.callCount(), 0);
});

test('a dirty cache or a new database UTC day rebuilds the cached home views even when dates match', async (t) => {
  const { writeRecords, table, replace, rebuildCache, clock, start, nextMinute } = setUp(t);
  writeRecords(RECORD);
  table.dates = [range(SEARCH)];

  await start();
  assert.equal(replace.mock.callCount(), 0);
  assert.equal(rebuildCache.mock.callCount(), 1);

  await nextMinute();
  assert.equal(rebuildCache.mock.callCount(), 1);

  table.cacheDirty = true;
  await nextMinute();
  assert.equal(rebuildCache.mock.callCount(), 2);
  assert.equal(table.cacheDirty, false);

  const dbToday = { value: '2026-06-10' };
  const readWithLag = t.mock.fn(async () => ({ ...table, today: dbToday.value }));
  const folder = mkdtempSync(join(tmpdir(), 'permission-check-skew-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'permissions.json');
  writeFileSync(path, JSON.stringify([RECORD]));
  const skewed = new PermissionCheck(
    { read: readWithLag, replace, rebuildCache },
    [{ purge: async () => 0 }],
    path,
    () => new Date('2026-06-11T00:00:05.000Z'),
  );
  skewed.start();
  await settle();
  assert.equal(rebuildCache.mock.callCount(), 3);

  dbToday.value = '2026-06-11';
  t.mock.timers.tick(MINUTE);
  await settle();
  assert.equal(rebuildCache.mock.callCount(), 4);
  await skewed.stop();
});

test('clears advert photos and pages when advert path is not permitted, and skips when records file is unreadable', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'permission-check-advert-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'permissions.json');
  const purgedPhotos: string[] = [];
  const purgedPages: string[] = [];
  const plan = {
    domain: 'roomver.com',
    host: 'www.roomver.com',
    pathPrefix: '/aquilerhabitaciones',
    loginPaths: /\/login/,
    paceMs: 60_000,
    dailyLimit: 300,
    firstBatch: 5,
    actions: [],
    reader: { version: 1, read: () => null },
  };
  const check = new PermissionCheck(
    { read: async () => ({ searches: [], dates: [], photoDates: [], copyDates: [], today: '2026-06-10', cacheDirty: false }), replace: async () => {}, rebuildCache: async () => {} },
    [{ purge: async () => 0 }],
    path,
    () => new Date('2026-06-10T12:00:00.000Z'),
    {
      plans: [plan],
      advertPages: { purgeSite: async (domain) => { purgedPages.push(domain); return 1; } },
      purgeAdvert: async (domain) => { purgedPhotos.push(domain); return 2; },
    },
  );
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  check.start();
  await settle();
  assert.deepEqual(purgedPhotos, []);
  assert.deepEqual(purgedPages, []);

  writeFileSync(path, JSON.stringify([{
    source: 'www.roomver.com',
    collect: ['/aquilerhabitaciones/'],
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    photos: true,
  }]));
  t.mock.timers.tick(MINUTE);
  await settle();
  assert.deepEqual(purgedPhotos, []);
  assert.deepEqual(purgedPages, []);

  writeFileSync(path, JSON.stringify([{
    source: 'www.roomver.com',
    collect: ['/distrito'],
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    photos: true,
  }]));
  t.mock.timers.tick(MINUTE);
  await settle();
  assert.deepEqual(purgedPhotos, ['roomver.com']);
  assert.deepEqual(purgedPages, ['roomver.com']);
  await check.stop();
});

test('every photo store is purged, and the log counts them together', async (t) => {
  const { lines, path, read, replace, rebuildCache } = setUp(t);
  const stores = [3, 4].map((count) => ({ purge: t.mock.fn(async (_today: string) => count) }));
  const check = new PermissionCheck({ read, replace, rebuildCache }, stores, path, () => new Date('2026-06-10T12:00:00.000Z'));
  writeFileSync(path, '[]');

  check.start();
  await settle();

  assert.deepEqual(stores.map(({ purge }) => purge.mock.calls.map(({ arguments: [today] }) => today)), [['2026-06-10'], ['2026-06-10']]);
  assert.ok(lines.some((line) => line.endsWith('because their permission ended: 7')));
});
