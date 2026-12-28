import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { permissionRefusal } from '../src/permissions/permission-records';
import {
  arePhotosAllowed,
  areSameDates,
  includesDay,
  permittedDates,
  photoCopyDates,
  readPermissionRecords,
} from '../src/permissions/permitted-dates';

const SEARCH = 'https://one.example.test/rentals/lima';
const record = (facts: object = {}) => ({
  source: 'one.example.test',
  collect: ['/rentals'],
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  ...facts,
});
const range = (startsOn: string, endsOn: string, search = SEARCH) => ({ search, startsOn, endsOn });

function recordsFile(t: TestContext, content: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'permitted-dates-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'permissions.json');
  writeFileSync(path, content);
  return path;
}

test('a search is permitted from the first to the last day of its record', () => {
  assert.deepEqual(permittedDates([record()], [SEARCH]), [range('2026-01-01', '2026-12-31')]);
});

test('a withdrawn record permits until the day before, and never after its end', () => {
  const lastDayWhen = (withdrawnDate: string) => permittedDates([record({ withdrawnDate })], [SEARCH])[0].endsOn;

  assert.equal(lastDayWhen('2026-06-15'), '2026-06-14');
  assert.equal(lastDayWhen('2026-03-01'), '2026-02-28');
  assert.equal(lastDayWhen('2026-12-31'), '2026-12-30');
  assert.equal(lastDayWhen('2027-01-01'), '2026-12-31');
  assert.equal(lastDayWhen('2027-05-01'), '2026-12-31');
});

test('a record withdrawn on or before its first day, or that ends before it starts, permits nothing', () => {
  const records = [
    record({ withdrawnDate: '2026-01-01' }),
    record({ withdrawnDate: '2025-06-01' }),
    record({ endDate: '2025-12-31' }),
  ];

  assert.deepEqual(permittedDates(records, [SEARCH]), []);
});

test('when two records cover a search and one is withdrawn, the other still counts', () => {
  const records = [record({ withdrawnDate: '2026-03-01' }), record({ collect: ['/'], endDate: '2026-09-30' })];

  assert.deepEqual(permittedDates(records, [SEARCH]), [
    range('2026-01-01', '2026-02-28'),
    range('2026-01-01', '2026-09-30'),
  ]);
});

test('two records with the same dates give one range', () => {
  assert.deepEqual(permittedDates([record(), record({ collect: ['/'] })], [SEARCH]), [
    range('2026-01-01', '2026-12-31'),
  ]);
});

test('a search is covered exactly when the permission check of the records allows it', (t) => {
  const records = [
    record({ startDate: '2000-01-01', endDate: '9999-12-31', collect: ['/rentals', '/sales/'] }),
    record({ startDate: '2000-01-01', endDate: '9999-12-31', source: 'two.example.test', collect: ['/'] }),
  ];
  const path = recordsFile(t, JSON.stringify(records));
  const covered = [
    'https://one.example.test/rentals',
    'http://one.example.test/rentals/lima?page=1',
    'https://one.example.test/sales/lima',
    'https://two.example.test/anything',
  ];
  const notCovered = [
    'https://one.example.test/rentals-in-lima',
    'https://one.example.test/sales',
    'https://one.example.test/',
    'https://www.one.example.test/rentals',
    'https://three.example.test/rentals',
    'ftp://one.example.test/rentals',
    'not an address',
  ];

  const searches = [...covered, ...notCovered];
  assert.deepEqual(permittedDates(records, searches).map(({ search }) => search), covered);
  assert.deepEqual(searches.filter((search) => !permissionRefusal(path, [search])), covered);
});

test('a valid file gives its records', (t) => {
  const records = [record(), record({ withdrawnDate: '2026-06-15' })];

  assert.deepEqual(readPermissionRecords(recordsFile(t, JSON.stringify(records))), { records });
});

test('a file that can not be used gives no records and a reason without its path or content', (t) => {
  const problemOf = (path: string) => {
    const { records, problem } = readPermissionRecords(path);
    assert.deepEqual(records, []);
    return problem;
  };
  const invalid = 'the file is not a list of valid permission records';
  const invalidPhotos = 'the field "photos" of a permission record must be true or false';
  const invalidPhotoCopies = 'the field "photoCopies" of a permission record must be true or false';

  assert.equal(problemOf(''), 'the file is missing');
  assert.equal(problemOf(`${recordsFile(t, '[]')}.gone`), 'the file is missing');
  assert.equal(problemOf(tmpdir()), "the file can't be read (EISDIR)");
  assert.equal(problemOf(recordsFile(t, 'invented agreement')), 'the file is not valid JSON');
  assert.equal(problemOf(recordsFile(t, 'null')), invalid);
  assert.equal(problemOf(recordsFile(t, JSON.stringify([record(), record({ contact: 'invented' })]))), invalid);
  assert.equal(problemOf(recordsFile(t, JSON.stringify([record({ endDate: '2026-02-30' })]))), invalid);
  assert.equal(problemOf(recordsFile(t, JSON.stringify([record(), record({ photos: 'invented' })]))), invalidPhotos);
  assert.equal(
    problemOf(recordsFile(t, JSON.stringify([record(), record({ photoCopies: 'invented' })]))),
    invalidPhotoCopies,
  );
});

test('photos are allowed only by a record that says so and covers the search', () => {
  const allowed = (facts: object, search = SEARCH) => arePhotosAllowed([record(facts)], search, '2026-06-15');

  assert.equal(allowed({ photos: true }), true);
  assert.equal(allowed({ photos: false }), false);
  assert.equal(allowed({}), false);
  assert.equal(allowed({ photos: true }, 'https://one.example.test/sales'), false);
  assert.equal(allowed({ photos: true }, 'https://two.example.test/rentals'), false);
});

test('photos are allowed from the first to the last day of the record', () => {
  const allowedOn = (day: string, facts: object = {}) =>
    arePhotosAllowed([record({ photos: true, ...facts })], SEARCH, day);

  assert.equal(allowedOn('2025-12-31'), false);
  assert.equal(allowedOn('2026-01-01'), true);
  assert.equal(allowedOn('2026-12-31'), true);
  assert.equal(allowedOn('2027-01-01'), false);
  assert.equal(allowedOn('2026-06-14', { withdrawnDate: '2026-06-15' }), true);
  assert.equal(allowedOn('2026-06-15', { withdrawnDate: '2026-06-15' }), false);
});

test('one current record with photos is enough, and an inactive one never counts', () => {
  const current = record({ collect: ['/'] });
  const inactive = [
    record({ photos: true, withdrawnDate: '2026-03-01' }),
    record({ photos: true, endDate: '2026-03-01' }),
    record({ photos: true, startDate: '2026-09-01' }),
  ];

  assert.equal(arePhotosAllowed([current, ...inactive], SEARCH, '2026-06-15'), false);
  assert.equal(arePhotosAllowed([current, ...inactive, record({ photos: true })], SEARCH, '2026-06-15'), true);
});

test('photos are not allowed when the file is missing or invalid', (t) => {
  const path = recordsFile(t, JSON.stringify([record({ photos: true }), record({ photos: 'invented' })]));
  const allowedBy = (file: string) => arePhotosAllowed(readPermissionRecords(file).records, SEARCH, '2026-06-15');

  assert.equal(allowedBy(path), false);
  assert.equal(allowedBy(`${path}.gone`), false);
});

test('photos do not change the permitted dates of a search', () => {
  const dates = [range('2026-01-01', '2026-12-31')];

  assert.deepEqual(permittedDates([record({ photos: true })], [SEARCH]), dates);
  assert.deepEqual(permittedDates([record({ photos: false })], [SEARCH]), dates);
  assert.deepEqual(permittedDates([record({ photos: true, photoCopies: true })], [SEARCH]), dates);
});

test('photo copies are off by default and require both photos and photoCopies on the same covering record', () => {
  const allowed = (facts: object, search = SEARCH) =>
    photoCopyDates([record(facts)], [search]).some((r) => includesDay(r, '2026-06-15'));

  assert.equal(allowed({}), false);
  assert.equal(allowed({ photos: true }), false);
  assert.equal(allowed({ photos: true, photoCopies: false }), false);
  assert.equal(allowed({ photoCopies: true }), false);
  assert.equal(allowed({ photos: false, photoCopies: true }), false);
  assert.equal(allowed({ photos: true, photoCopies: true }), true);
  assert.equal(allowed({ photos: true, photoCopies: true }, 'https://one.example.test/sales'), false);
  assert.equal(allowed({ photos: true, photoCopies: true }, 'https://two.example.test/rentals'), false);
  assert.deepEqual(photoCopyDates([record({ photos: true }), record({ photoCopies: true })], [SEARCH]), []);
});

test('photo copies follow the record dates and ignore withdrawn, ended or future records', () => {
  const allowedOn = (day: string, facts: object = {}) =>
    photoCopyDates([record({ photos: true, photoCopies: true, ...facts })], [SEARCH]).some((r) => includesDay(r, day));

  assert.equal(allowedOn('2025-12-31'), false);
  assert.equal(allowedOn('2026-01-01'), true);
  assert.equal(allowedOn('2026-12-31'), true);
  assert.equal(allowedOn('2027-01-01'), false);
  assert.equal(allowedOn('2026-06-14', { withdrawnDate: '2026-06-15' }), true);
  assert.equal(allowedOn('2026-06-15', { withdrawnDate: '2026-06-15' }), false);

  const inactive = [
    record({ photos: true, photoCopies: true, withdrawnDate: '2026-03-01' }),
    record({ photos: true, photoCopies: true, endDate: '2026-03-01' }),
    record({ photos: true, photoCopies: true, startDate: '2026-09-01' }),
  ];
  assert.deepEqual(
    photoCopyDates([record({ photos: true }), ...inactive], [SEARCH]).filter((r) => includesDay(r, '2026-06-15')),
    [],
  );
  assert.equal(
    photoCopyDates([...inactive, record({ photos: true, photoCopies: true })], [SEARCH]).some((r) =>
      includesDay(r, '2026-06-15'),
    ),
    true,
  );
});

test('photo copies are not allowed when the file is missing or invalid', (t) => {
  const path = recordsFile(
    t,
    JSON.stringify([record({ photos: true, photoCopies: true }), record({ photoCopies: 'invented' })]),
  );
  const datesFrom = (file: string) => photoCopyDates(readPermissionRecords(file).records, [SEARCH]);

  assert.deepEqual(datesFrom(path), []);
  assert.deepEqual(datesFrom(`${path}.gone`), []);
});

test('dates are the same in any order, and not when one differs', () => {
  const first = range('2026-01-01', '2026-06-30');
  const second = range('2026-08-01', '2026-12-31');

  assert.equal(areSameDates([first, second], [second, first]), true);
  assert.equal(areSameDates([first, second], [first]), false);
  assert.equal(areSameDates([first], [first, second]), false);
  assert.equal(areSameDates([first], [second]), false);
  assert.equal(areSameDates([], []), true);
});
