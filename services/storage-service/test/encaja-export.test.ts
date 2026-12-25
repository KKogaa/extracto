import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { planEncajaExport } from '../src/services/encaja-export';
import { runExportCli } from '../src/export-cli';
import { createTursoClient } from '../src/turso/client';
import type { ExportHome, ExportSnapshot, LatestCollection } from '../src/turso/export-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

const SEARCH = 'https://one.example.test/search';
const OTHER_SEARCH = 'https://two.example.test/search';

const home = (homeId: string, facts: Partial<ExportHome> = {}): ExportHome => ({
  homeId,
  rentalUnit: 'whole_home',
  operation: 'rent',
  price: { amount: 2500, currency: 'PEN' },
  maintenance: null,
  areaM2: null,
  bedrooms: null,
  district: null,
  balcony: null,
  parking: null,
  petsAllowed: null,
  furnished: null,
  links: [{ url: `https://one.example.test/${homeId}`, searches: [SEARCH] }],
  ...facts,
});
const collection = (search: string, facts: Partial<LatestCollection> = {}): LatestCollection => ({
  search,
  state: 'complete',
  reason: null,
  startedAt: '2026-01-01T00:00:00.000Z',
  ...facts,
});
const snapshot = (homes: ExportHome[], collections = [collection(SEARCH)]): ExportSnapshot => ({ homes, collections });
const permitted = () => undefined;
const withdrawn = (search: string) => (search === OTHER_SEARCH ? 'Permission for two.example.test was withdrawn' : undefined);
const exported = (result: ReturnType<typeof planEncajaExport>) => {
  assert.equal(result.status, 'file');
  return result.status === 'file' ? result.csv.trimEnd().split('\r\n') : [];
};

test('writes one row per home with encaja column names and values', () => {
  const full = home('abc', {
    maintenance: 'included',
    areaM2: 70.456,
    bedrooms: 0,
    district: 'Jesús María',
    balcony: true,
    parking: false,
    links: [
      { url: 'https://one.example.test/a,b', searches: [SEARCH] },
      { url: 'https://one.example.test/second', searches: [SEARCH] },
    ],
  });
  const paid = home('def', { price: { amount: 900, currency: null }, maintenance: { amount: 300, currency: 'USD' } });

  assert.deepEqual(exported(planEncajaExport(snapshot([full, paid]), permitted)), [
    'codigo,enlace,alquiler,moneda,mantenimiento,moneda_mantenimiento,area_m2,dormitorios,distrito,balcon,estacionamiento,mascotas,amoblado',
    'abc,"https://one.example.test/a,b",2500,PEN,incluido,,70.46,0,Jesús María,si,no,,',
    'def,https://one.example.test/def,900,,300,USD,,,,,,,',
  ]);
});

test('leaves a link encaja would reject, and a district holding digits, empty', () => {
  const links = [{ url: 'https://one.example.test/a?phone=1', searches: [SEARCH] }];
  const [, row] = exported(planEncajaExport(snapshot([home('abc', { links, district: 'Lima 999' })]), permitted));

  assert.equal(row, 'abc,,2500,PEN,,,,,,,,,');
  const [, misencoded] = exported(planEncajaExport(snapshot([home('def', { district: 'Jes\uFFFDs Mar\u00eda' })]), permitted));
  assert.equal(misencoded, 'def,https://one.example.test/def,2500,PEN,,,,,,,,,');
});

test('leaves out and counts rooms, unknown units, sales and homes without facts', () => {
  const result = planEncajaExport(
    snapshot([
      home('a'),
      home('b', { rentalUnit: 'private_room' }),
      home('c', { rentalUnit: 'unknown' }),
      home('d', { operation: 'sale' }),
      home('e', { price: null }),
    ]),
    permitted,
  );

  assert.equal(exported(result).length, 2);
  assert.deepEqual(result.notes, [
    'Homes left out, rooms or of unknown rental unit: 2',
    'Homes left out, not a monthly rental: 1',
    'Homes left out, without facts: 1',
  ]);
});

test('includes nothing of a refused source, not even a home it shares, and ignores its collections', () => {
  const other = { url: 'https://two.example.test/x', searches: [OTHER_SEARCH] };
  const shared = home('shared', { links: [...home('shared').links, other] });
  const unsearched = home('unsearched', { links: [{ url: 'https://one.example.test/u', searches: [] }] });
  const collections = [collection(SEARCH), collection(OTHER_SEARCH, { state: 'open' })];

  const result = planEncajaExport(
    snapshot([home('mine'), home('theirs', { links: [other] }), shared, unsearched], collections),
    withdrawn,
  );

  assert.deepEqual(exported(result).slice(1).map((row) => row.split(',')[0]), ['mine']);
  assert.deepEqual(result.notes, [
    'Homes left out, without permission: 3',
    'Permission for two.example.test was withdrawn',
  ]);
});

test('writes no file while the latest collection of an included search is not complete', () => {
  const links = [{ url: 'https://two.example.test/x', searches: [OTHER_SEARCH] }];
  const failed = collection(SEARCH, { state: 'incomplete', reason: 'page 2: blocked' });
  const open = collection(OTHER_SEARCH, { state: 'open' });

  const result = planEncajaExport(snapshot([home('a'), home('b', { links })], [failed, open]), permitted);

  assert.equal(result.status, 'no_file');
  assert.match(result.status === 'no_file' ? result.reason : '', /page 2: blocked.*still running, or pages are missing/);
});

test('says there are no current listings instead of writing an empty file', () => {
  const result = planEncajaExport(snapshot([]), permitted);

  assert.deepEqual(result, { status: 'no_file', reason: 'there are no current listings to export', notes: [] });
});

test('the command reads the database, checks the records and writes the file only when it may', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'export-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const url = `file:${join(directory, 'homes.db')}`;
  const client = createTursoClient({ url, authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const seen = '2026-01-01T00:00:00.000Z';
  await client.batch(
    [
      `INSERT INTO homes (home_id, operation, property_type, price_amount, price_currency, rental_unit, active,
        first_seen_at, last_seen_at) VALUES ('abc', 'rent', 'apartment', 1500, 'PEN', 'whole_home', 1, '${seen}', '${seen}')`,
      `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES ('one.example.test', '1', 'abc', 'https://one.example.test/1', 1, '${seen}', '${seen}')`,
      `INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('one.example.test', '1', '${SEARCH}')`,
      `INSERT INTO collections (search, started_at, pages, state) VALUES ('${SEARCH}', '${seen}', 1, 'complete')`,
    ],
    'write',
  );
  const records = join(directory, 'permissions.json');
  const path = join(directory, 'encaja.csv');
  const record = { source: 'one.example.test', collect: ['/'], startDate: '2000-01-01', endDate: '2999-01-01' };
  const run = (permissionRecordsPath: string) =>
    runExportCli([path], { turso: { url, authToken: '' }, permissionRecordsPath }, () => {});

  writeFileSync(records, JSON.stringify([{ ...record, endDate: '2000-01-02' }]));
  assert.equal(await run(records), false);
  assert.equal(await run(join(directory, 'missing.json')), false);
  await assert.rejects(run(''), /PERMISSION_RECORDS_PATH is not set/);
  assert.equal(existsSync(path), false);

  writeFileSync(records, JSON.stringify([record]));
  assert.equal(await run(records), true);
  assert.match(readFileSync(path, 'utf8'), /^codigo,.*\r\nabc,https:\/\/one\.example\.test\/1,1500,PEN,/);
});
