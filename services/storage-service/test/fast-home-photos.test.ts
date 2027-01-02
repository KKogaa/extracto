import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

type Facts = Record<string, InValue>;

interface Link {
  domain: string;
  listing?: string;
  photos: number;
  search?: string;
  active?: number;
  seenDaysAgo?: number;
  takenDown?: string[];
}

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const DAY_MS = 24 * 60 * 60 * 1000;
const COLUMNS = ['code', 'position', 'url', 'source'];
const EVERY_PHOTO = '';

const WITH_PHOTOS = 'homes-with-photos';
const WITHOUT_PHOTOS = 'homes-without-photos';
const PHOTOS_ENDED = 'photos-ended';
const HOMES_ENDED = 'homes-ended';

const NOW = Date.now();
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const day = (offset: number) => daysAgo(-offset).slice(0, 10);

const KINDS: Record<string, Facts> = {
  whole: { rental_unit: 'whole_home' },
  private: { rental_unit: 'private_room', property_type: 'room' },
  shared: { rental_unit: 'shared_room', property_type: 'room' },
  roommate: { rental_unit: 'unknown', roommate_option: 1, rental_evidence: 'invented' },
  unknown: { rental_unit: 'unknown' },
  sale: { operation: 'sale' },
  'sale-office': { operation: 'sale', property_type: 'office' },
  'sale-room': { operation: 'sale', rental_unit: 'private_room' },
  vacation: { operation: 'vacation_rental' },
};

const FACTS: Record<string, Facts> = {
  nothing: {},
  price: { price_amount: 1500, price_currency: 'PEN' },
  'tiny-price': { price_amount: 0.001, price_currency: 'PEN' },
  included: { maintenance_included: 1 },
  'not-included': { maintenance_included: 0 },
  maintenance: { maintenance_amount: 200, maintenance_currency: 'PEN' },
  area: { area_m2: 60 },
  bedrooms: { bedrooms: 2 },
  district: { district: 'Invented District' },
  'district-number': { district: 'Invented 5' },
  'district-long': { district: 'x'.repeat(61) },
  'district-broken': { district: 'Invented \uFFFD' },
  balcony: { balcony: 0 },
  parking: { parking: 1 },
  pets: { pets_allowed: 0 },
  furnished: { furnished: 1 },
  'built-area': { built_area_m2: 80 },
  age: { age_years: 0 },
  condition: { sale_condition: 'new' },
};

const KINDS_WITHOUT_BEDROOMS = ['private', 'shared', 'roommate', 'sale-room'];

const AGES: Record<string, Facts> = {
  today: { last_seen_at: daysAgo(0) },
  'eight-days': { last_seen_at: daysAgo(8) },
  'eleven-days': { last_seen_at: daysAgo(11) },
  delisted: { last_seen_at: daysAgo(0), active: 0 },
};

const LINKS: Record<string, Link[]> = {
  single: [{ domain: ONE, photos: 4 }],
  'most-photos': [{ domain: ONE, photos: 2, seenDaysAgo: 5 }, { domain: TWO, photos: 5 }],
  'seen-first': [{ domain: ONE, photos: 3 }, { domain: TWO, photos: 3, seenDaysAgo: 5 }],
  'domain-order': [{ domain: TWO, photos: 3 }, { domain: ONE, photos: 3 }],
  'same-domain': [{ domain: ONE, listing: 'b', photos: 3 }, { domain: ONE, listing: 'a', photos: 3 }],
  inactive: [{ domain: ONE, photos: 3, active: 0 }],
  'one-inactive': [{ domain: ONE, photos: 3 }, { domain: TWO, photos: 5, active: 0, search: HOMES_ENDED }],
  'one-not-permitted': [{ domain: ONE, photos: 3 }, { domain: TWO, photos: 5, search: HOMES_ENDED }],
  'photos-not-permitted': [{ domain: ONE, photos: 3, search: WITHOUT_PHOTOS }],
  'one-photos-ended': [{ domain: ONE, photos: 3 }, { domain: TWO, photos: 5, search: PHOTOS_ENDED }],
  'photo-taken-down': [{ domain: ONE, photos: 5, takenDown: ['2', '3', '4'] }, { domain: TWO, photos: 4, takenDown: ['2'] }],
  'home-taken-down': [{ domain: ONE, photos: 3, takenDown: [EVERY_PHOTO] }, { domain: TWO, photos: 5 }],
  'no-photos': [{ domain: ONE, photos: 0 }],
};

const HOMES = Object.entries(LINKS).flatMap(([linksName, links]) =>
  Object.entries(AGES).flatMap(([ageName, age]) =>
    Object.entries(KINDS).flatMap(([kindName, kind]) =>
      Object.entries(FACTS)
        .filter(([factName]) => factName !== 'bedrooms' || !KINDS_WITHOUT_BEDROOMS.includes(kindName))
        .map(([factName, fact]) => ({
          code: [linksName, ageName, kindName, factName].join('/'),
          facts: { ...kind, ...age, ...fact },
          links,
        })),
    ),
  ),
);

async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  return client;
}

function insertAll(client: Client, table: string, defaults: Facts, rows: Facts[]) {
  const columns = [...new Set([defaults, ...rows].flatMap((row) => Object.keys(row)))];
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')})
      SELECT ${columns.map((column) => `value ->> '${column}'`).join(', ')} FROM json_each(?)`,
    args: [JSON.stringify(rows.map((row) => ({ ...defaults, ...row })))],
  });
}

async function fill(client: Client) {
  const permitted = { starts_on: day(-30), ends_on: day(30) };
  const ended = { starts_on: day(-30), ends_on: day(-2) };
  await insertAll(client, 'search_permissions', permitted, [
    { search: WITH_PHOTOS },
    { search: WITHOUT_PHOTOS },
    { search: PHOTOS_ENDED },
    { search: HOMES_ENDED, ...ended },
  ]);
  await insertAll(client, 'photo_permissions', permitted, [
    { search: WITH_PHOTOS },
    { search: HOMES_ENDED },
    { search: PHOTOS_ENDED, ...ended },
  ]);
  await insertAll(
    client,
    'homes',
    { operation: 'rent', property_type: 'apartment', rental_unit: 'whole_home', active: 1, first_seen_at: daysAgo(20) },
    HOMES.map(({ code, facts }) => ({ home_id: code, ...facts })),
  );

  const links = HOMES.flatMap(({ code, links }) =>
    links.map((link) => ({ ...link, code, key: { domain: link.domain, listing_id: `${code}/${link.listing ?? ''}` } })),
  );
  await insertAll(
    client,
    'home_sources',
    { url: 'https://example.test/home', last_seen_at: daysAgo(0) },
    links.map(({ key, code, active = 1, seenDaysAgo = 1 }) => ({
      ...key,
      home_id: code,
      active,
      first_seen_at: daysAgo(seenDaysAgo),
    })),
  );
  await insertAll(
    client,
    'home_source_searches',
    {},
    links.map(({ key, search = WITH_PHOTOS }) => ({ ...key, search })),
  );
  await insertAll(
    client,
    'listing_photos',
    {},
    links.flatMap(({ key, photos }) =>
      Array.from({ length: photos }, (_, index) => ({
        ...key,
        position: index + 1,
        photo_key: String(index + 1),
        url: `https://photos.example.test/${key.domain}/${key.listing_id}/${index + 1}.jpg`,
      })),
    ),
  );
  await insertAll(
    client,
    'photo_takedowns',
    { taken_down_at: daysAgo(0) },
    links.flatMap(({ key, takenDown = [] }) => takenDown.map((photo_key) => ({ ...key, photo_key }))),
  );
}

async function read(client: Client, sql: string, args: InValue[] = []) {
  const { columns, rows } = await client.execute({ sql, args });
  return { columns, rows: rows.map((row) => ({ ...row })) };
}

const readView = (client: Client) => read(client, 'SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');

const readOf = (codes: string[]) =>
  `SELECT ${COLUMNS.join(', ')}, copy_id FROM encaja_home_photos_v1
    WHERE code IN (${codes.map(() => '?').join(', ')}) ORDER BY code, position`;

test('migration 014 keeps the columns and every row of the photo view', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 13));
  await fill(client);
  const before = await readView(client);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 14)), [14]);

  assert.deepEqual(before.columns, COLUMNS);
  assert.deepEqual(await readView(client), before);
  const linksShown = new Set(before.rows.map(({ code }) => String(code).split('/')[0]));
  assert.deepEqual(
    [...linksShown].sort(),
    [
      'domain-order',
      'most-photos',
      'one-inactive',
      'one-photos-ended',
      'photo-taken-down',
      'same-domain',
      'seen-first',
      'single',
    ],
  );
});

test('migration 016 only adds copy_id to the photo view, empty in every row', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 15));
  await fill(client);
  const before = await readView(client);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 16)), [16]);

  const after = await readView(client);
  assert.ok(before.rows.length > 0);
  assert.deepEqual(after.columns, [...before.columns, 'copy_id']);
  assert.deepEqual(after.rows, before.rows.map((row) => ({ ...row, copy_id: null })));
});

test('the homes with photos are those of the three home views', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  await fill(client);

  const withPhotos = await read(
    client,
    "SELECT DISTINCT code FROM encaja_home_photos_v1 WHERE code LIKE 'single/%' ORDER BY code",
  );
  const shown = await read(
    client,
    `SELECT code FROM (
      SELECT code FROM encaja_homes_v1 UNION ALL SELECT code FROM encaja_rooms_v1 UNION ALL SELECT code FROM encaja_sales_v1
    ) WHERE code LIKE 'single/%' ORDER BY code`,
  );

  assert.ok(shown.rows.length > 0);
  assert.deepEqual(withPhotos.rows, shown.rows);
});

for (const size of [1, 20]) {
  test(`a read of ${size} homes by code searches every table by the keys of those homes`, async (t) => {
    const client = await emptyDatabase(t);
    await migrate(client, MIGRATIONS);
    await fill(client);
    const all = await readView(client);
    const codes = [...new Set(all.rows.map(({ code }) => String(code)))].slice(0, size);

    const { rows: plan } = await read(client, `EXPLAIN QUERY PLAN ${readOf(codes)}`, codes);
    const steps = plan.map(({ detail }) => String(detail)).filter((detail) => /^(SCAN|SEARCH|MATERIALIZE)/.test(detail));
    const wide = steps
      .filter((step) => !/^SCAN (\(subquery-\d+\)|encaja_home_photos_v1)$/.test(step))
      .filter(
        (step) =>
          step.includes('AUTOMATIC') ||
          !/^SEARCH \w+ USING .*\((home_id=\?|code=\?|rowid=\?|domain=\? AND listing_id=\?|domain=\? AND photo_key=\?|search=\?)/.test(step),
      );

    assert.equal(codes.length, size);
    assert.ok(steps.some((step) => step.startsWith('SEARCH')));
    assert.deepEqual(wide, []);
    assert.deepEqual(
      (await read(client, readOf(codes), codes)).rows,
      all.rows.filter(({ code }) => codes.includes(String(code))),
    );
  });
}
