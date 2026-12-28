import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPermissionStore } from '../src/turso/permission-store';
import type { RealEstateListing } from '../src/types/real-estate.types';

type Facts = Record<string, InValue>;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const day = (offset: number) => new Date(NOW + offset * DAY_MS).toISOString().slice(0, 10);

const TOTAL_HOMES = 11_696;
const EXTRA_SOURCES = 10;
const TOTAL_SEARCHES = 516;
const TOTAL_HSS = 16_940;

const COLLECTION_SETTINGS = {
  abandonedAfterMs: 24 * 60 * 60 * 1000,
  minFailedInARow: 2,
  confirmedNextLinkHosts: ['one.example.test'],
};

const EXPECTED_COLUMNS = {
  homes: [
    'code', 'url', 'rent_amount', 'rent_currency', 'maintenance_included', 'maintenance_amount',
    'maintenance_currency', 'bills_included', 'bills_covered', 'bills_covered_by', 'area_m2',
    'bedrooms', 'district', 'balcony', 'parking', 'pets_allowed', 'furnished', 'last_seen_at',
    'address', 'fridge', 'washing_machine',
  ],
  rooms: [
    'code', 'url', 'rental_unit', 'rent_amount', 'rent_currency', 'maintenance_included',
    'maintenance_amount', 'maintenance_currency', 'bills_included', 'bills_covered',
    'bills_covered_by', 'area_m2', 'district', 'balcony', 'parking', 'pets_allowed', 'furnished',
    'bathroom_type', 'max_occupants', 'current_housemates', 'minimum_stay_months',
    'tenant_preference', 'last_seen_at', 'address', 'fridge', 'washing_machine',
  ],
  sales: [
    'code', 'url', 'property_type', 'sale_price_amount', 'sale_price_currency',
    'maintenance_included', 'maintenance_amount', 'maintenance_currency', 'area_m2',
    'built_area_m2', 'age_years', 'sale_condition', 'bedrooms', 'district', 'balcony',
    'parking', 'pets_allowed', 'furnished', 'last_seen_at', 'address',
  ],
};

async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  return client;
}

async function insertJson(client: Client, table: string, rows: Facts[]) {
  const cols = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const chunkSize = 2000;
  for (let i = 0; i < rows.length; i += chunkSize) {
    await client.execute({
      sql: `INSERT INTO ${table} (${cols.join(', ')})
        SELECT ${cols.map((col) => `value ->> '${col}'`).join(', ')} FROM json_each(?)`,
      args: [JSON.stringify(rows.slice(i, i + chunkSize))],
    });
  }
}

async function read(client: Client, sql: string) {
  const { columns, rows } = await client.execute(sql);
  return { columns, rows: rows.map((row) => ({ ...row })) };
}

function buildRealScaleDataset() {
  const perms: Facts[] = [];
  for (let i = 0; i < TOTAL_SEARCHES; i++) {
    const expired = i >= 490 && i < 505;
    const future = i >= 505;
    perms.push({
      search: `https://site${i % 4}.example.test/search-${i}`,
      starts_on: future ? day(2) : day(-60),
      ends_on: expired ? day(-2) : day(30),
    });
  }

  const homes: Facts[] = [];
  const sources: Facts[] = [];
  const hss: Facts[] = [];

  for (let i = 0; i < TOTAL_HOMES; i++) {
    const code = `home_${String(i).padStart(6, '0')}`;
    const isPrivateRoom = i % 15 === 0;
    const isSharedRoom = i % 40 === 1;
    const isRoommate = i % 60 === 2;
    const isSale = i % 25 === 3;
    const isOffice = i % 100 === 4;
    const isOld8 = i % 18 === 5;
    const isOld11 = i % 30 === 6;
    const isInactive = i % 28 === 7;
    const isNoFacts = i % 200 === 8;
    const isContactUrl = i % 90 === 0;
    const isPhoneAddress = i % 75 === 0;
    const isBadDistrict = i % 80 === 0;
    const isRoom = isPrivateRoom || isSharedRoom || isRoommate;
    const domain = `site${i % 4}.example.test`;
    const url = isContactUrl
      ? i % 180 === 0
        ? `https://${domain}/listing/${i}?phone=123456`
        : `https://WA.me/51999888777`
      : `https://${domain}/inmueble-${i}`;

    const rentalUnit = isPrivateRoom
      ? 'private_room'
      : isSharedRoom
        ? 'shared_room'
        : isRoommate || isOffice
          ? 'unknown'
          : 'whole_home';
    const seen = isOld11 ? daysAgo(11) : isOld8 ? daysAgo(8) : daysAgo(i % 6);

    homes.push({
      home_id: code,
      operation: isSale ? 'sale' : 'rent',
      property_type: isOffice ? 'office' : isRoom ? 'room' : isSale && i % 50 === 3 ? 'house' : 'apartment',
      price_amount: isNoFacts ? null : isSale ? 180000 + (i % 20) * 5000 : i % 120 === 9 ? 0.001 : 1500.456 + (i % 30),
      price_currency: isNoFacts ? null : isSale ? 'USD' : 'PEN',
      maintenance_included: isNoFacts ? 0 : i % 5 === 0 ? 1 : 0,
      maintenance_amount: isNoFacts || i % 5 === 0 ? null : 200.129,
      maintenance_currency: isNoFacts || i % 5 === 0 ? null : 'PEN',
      bills_included: isNoFacts ? 'all' : i % 7 === 0 ? 'some' : null,
      bills_covered: isNoFacts ? 'water' : i % 7 === 0 ? 'water' : null,
      bills_covered_by: isNoFacts ? 'rent' : i % 7 === 0 ? 'rent' : null,
      area_m2: isNoFacts ? null : isRoom ? 18.234 : 70.456 + (i % 30),
      built_area_m2: isSale && !isNoFacts ? 60.124 : null,
      age_years: isSale && !isNoFacts ? i % 10 : null,
      sale_condition: isSale && !isNoFacts ? (i % 2 === 0 ? 'new' : 'resale') : null,
      bedrooms: isNoFacts || isRoom ? null : i % 5,
      district: isNoFacts
        ? null
        : isBadDistrict
          ? 'Invented 99'
          : `Distrito ${'ABCDEFGHIJKLMNOPQRST'[i % 20]}`,
      address: isPhoneAddress ? 'tel 987-654-321' : i % 2 === 0 ? `Av. Inventada ${i % 500}, 15039` : null,
      balcony: isNoFacts ? null : i % 3 === 0 ? 1 : 0,
      parking: isNoFacts ? null : i % 4 === 0 ? 1 : null,
      pets_allowed: isNoFacts ? null : i % 5 === 0 ? 0 : null,
      furnished: isNoFacts ? null : i % 2 === 0 ? 1 : 0,
      fridge: i % 6 === 0 ? 1 : null,
      washing_machine: i % 8 === 0 ? 0 : null,
      rental_unit: rentalUnit,
      roommate_option: isRoommate ? 1 : null,
      rental_evidence_source: isRoommate ? 'words' : null,
      rental_evidence: isRoommate ? 'invented' : null,
      bathroom_type: isRoom ? 'private' : null,
      max_occupants: isRoom ? 2 : null,
      current_housemates: isRoom ? 1 : null,
      minimum_stay_months: isRoom ? 6 : null,
      tenant_preference: isRoom ? (i % 2 === 0 ? 'Solo Mujeres' : 'texto con 999888777') : null,
      active: isInactive ? 0 : 1,
      first_seen_at: daysAgo(20),
      last_seen_at: seen,
    });
    sources.push({
      domain,
      listing_id: `lid_${i}`,
      home_id: code,
      url,
      active: isInactive ? 0 : 1,
      first_seen_at: daysAgo(15 + (i % 5)),
      last_seen_at: seen,
    });
    hss.push({ domain, listing_id: `lid_${i}`, search: perms[i % TOTAL_SEARCHES].search });
  }

  for (let i = 0; i < EXTRA_SOURCES; i++) {
    const code = `home_${String(i * 100 + 10).padStart(6, '0')}`;
    const domain = `site${(i + 1) % 4}.example.test`;
    sources.push({
      domain,
      listing_id: `extra_${i}`,
      home_id: code,
      url: `https://${domain}/extra-${i}`,
      active: i % 2 === 0 ? 1 : 0,
      first_seen_at: daysAgo(i % 3 === 0 ? 25 : 10),
      last_seen_at: daysAgo(1),
    });
    hss.push({ domain, listing_id: `extra_${i}`, search: perms[(i * 11) % TOTAL_SEARCHES].search });
  }

  let extraHss = TOTAL_HSS - hss.length;
  for (let i = 0; extraHss > 0; i = (i + 1) % TOTAL_HOMES) {
    const domain = `site${i % 4}.example.test`;
    const searchIdx = (i + 1) % TOTAL_SEARCHES;
    if (searchIdx === i % TOTAL_SEARCHES) continue;
    hss.push({ domain, listing_id: `lid_${i}`, search: perms[searchIdx].search });
    extraHss--;
  }

  return { perms, homes, sources, hss };
}

test('migration 015 keeps the columns and every row of homes, rooms and sales at real scale', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 14));
  const data = buildRealScaleDataset();
  await insertJson(client, 'search_permissions', data.perms);
  await insertJson(client, 'homes', data.homes);
  await insertJson(client, 'home_sources', data.sources);
  await insertJson(client, 'home_source_searches', data.hss);

  const beforeHomes = await read(client, 'SELECT * FROM encaja_homes_v1 ORDER BY code');
  const beforeRooms = await read(client, 'SELECT * FROM encaja_rooms_v1 ORDER BY code');
  const beforeSales = await read(client, 'SELECT * FROM encaja_sales_v1 ORDER BY code');

  assert.deepEqual(beforeHomes.columns, EXPECTED_COLUMNS.homes);
  assert.deepEqual(beforeRooms.columns, EXPECTED_COLUMNS.rooms);
  assert.deepEqual(beforeSales.columns, EXPECTED_COLUMNS.sales);
  assert.ok(beforeHomes.rows.length > 5000);
  assert.ok(beforeRooms.rows.length > 500);
  assert.ok(beforeSales.rows.length > 100);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 15)), [15]);

  assert.deepEqual(await read(client, 'SELECT dirty, writing FROM encaja_cache_state'), {
    columns: ['dirty', 'writing'],
    rows: [{ dirty: 0, writing: 0 }],
  });
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_homes_v1 ORDER BY code'), beforeHomes);
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_rooms_v1 ORDER BY code'), beforeRooms);
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_sales_v1 ORDER BY code'), beforeSales);

  await client.execute('UPDATE encaja_cache_state SET dirty = 1 WHERE id = 1');
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_homes_v1 ORDER BY code'), beforeHomes);
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_rooms_v1 ORDER BY code'), beforeRooms);
  assert.deepEqual(await read(client, 'SELECT * FROM encaja_sales_v1 ORDER BY code'), beforeSales);
});

test('cached reads scan the cache table and live fallbacks do not materialize links or sort', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);

  for (const [view, cache] of [
    ['encaja_homes_v1', 'encaja_homes_cache'],
    ['encaja_rooms_v1', 'encaja_rooms_cache'],
    ['encaja_sales_v1', 'encaja_sales_cache'],
  ]) {
    const plan = (await read(client, `EXPLAIN QUERY PLAN SELECT * FROM ${view}`)).rows
      .map(({ detail }) => String(detail))
      .join('\n');
    assert.ok(plan.includes(`SCAN ${cache}`), plan);
    assert.ok(!plan.includes('MATERIALIZE links'), plan);
    assert.ok(!plan.includes('AUTOMATIC'), plan);
    assert.ok(!/\bOVER\b/.test(plan), plan);
  }

  const refreshPlan = (
    await read(
      client,
      `EXPLAIN QUERY PLAN SELECT h.code FROM json_each('["a"]') j JOIN encaja_homes_live h ON h.code = j.value`,
    )
  ).rows
    .map(({ detail }) => String(detail))
    .join('\n');
  assert.ok(refreshPlan.includes('(home_id=?)'), refreshPlan);

  const salePlan = (await read(client, 'EXPLAIN QUERY PLAN SELECT * FROM encaja_sales_live')).rows
    .map(({ detail }) => String(detail))
    .join('\n');
  assert.ok(salePlan.includes('homes_sale_active_seen'), salePlan);
});

test('direct writes flip dirty without breaking reads, and permission-store rebuild restores clean cache', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  const search = 'https://one.example.test/rent';
  const permissions = new TursoPermissionStore(client);
  await permissions.replace([{ search, startsOn: day(-10), endsOn: day(10) }], [], []);

  await insertJson(client, 'homes', [
    {
      home_id: 'manual_home',
      operation: 'rent',
      property_type: 'apartment',
      rental_unit: 'whole_home',
      price_amount: 1800,
      price_currency: 'PEN',
      active: 1,
      first_seen_at: daysAgo(1),
      last_seen_at: daysAgo(0),
    },
  ]);
  await insertJson(client, 'home_sources', [
    {
      domain: 'one.example.test',
      listing_id: 'manual_1',
      home_id: 'manual_home',
      url: 'https://one.example.test/manual_1',
      active: 1,
      first_seen_at: daysAgo(1),
      last_seen_at: daysAgo(0),
    },
  ]);
  await insertJson(client, 'home_source_searches', [
    { domain: 'one.example.test', listing_id: 'manual_1', search },
  ]);

  assert.equal((await permissions.read()).cacheDirty, true);
  assert.deepEqual(
    (await read(client, 'SELECT code FROM encaja_homes_v1')).rows,
    [{ code: 'manual_home' }],
  );

  await permissions.rebuildCache();
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual(
    (await read(client, 'SELECT code FROM encaja_homes_v1')).rows,
    [{ code: 'manual_home' }],
  );

  await client.execute('DELETE FROM search_permissions');
  assert.equal((await permissions.read()).cacheDirty, true);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, []);
});

test('storage-service stores keep the cache clean and consistent across saves, delists and withdrawals', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  const search = 'https://one.example.test/rent';
  const permissions = new TursoPermissionStore(client);
  const homes = new TursoHomeStore(client, () => 'home_saved_1');
  const collections = new TursoCollectionStore(client, COLLECTION_SETTINGS);

  await permissions.replace([{ search, startsOn: day(-10), endsOn: day(10) }], [], []);
  const listing: RealEstateListing = {
    domain: 'one.example.test',
    listingId: 'offer-1',
    url: 'https://one.example.test/offer-1',
    operation: 'rent',
    propertyType: 'apartment',
    price: { amount: 2200, currency: 'PEN', usdAmount: null },
    maintenance: null,
    areaM2: 75,
    builtAreaM2: null,
    ageYears: null,
    saleCondition: null,
    bedrooms: 2,
    bathrooms: 1,
    district: 'Miraflores',
    address: 'Av. Inventada 10',
    addressKey: null,
    balcony: true,
    parking: null,
    petsAllowed: null,
    furnished: true,
    fridge: null,
    washingMachine: null,
    publishedAt: null,
    rentalUnit: 'whole_home',
    roommateOption: null,
    rentalEvidence: null,
    bathroomType: null,
    maxOccupants: null,
    currentHousemates: null,
    tenantPreference: null,
    billsIncluded: null,
    billsCovered: null,
    billsCoveredBy: null,
    minimumStayMonths: null,
    visitorsAllowed: null,
    smokingAllowed: null,
    sharedAreas: null,
  };

  await homes.saveListings([listing], new Date(daysAgo(0)));
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, []);

  await collections.recordPage(
    { search, startedAt: daysAgo(1), page: 1, pages: 2 },
    { problem: null, listings: [[listing.domain, listing.listingId, 'rent']], unread: [], hasNextPage: false },
    new Date(daysAgo(0)),
    { hasNextPages: true, isRefused: false },
  );
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, [{ code: 'home_saved_1' }]);

  await permissions.replace([{ search, startsOn: day(-10), endsOn: day(-1) }], [], []);
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, []);

  await permissions.replace([{ search, startsOn: day(-10), endsOn: day(10) }], [], []);
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, [{ code: 'home_saved_1' }]);

  for (const offset of [6, 5, 4]) {
    await collections.recordPage(
      { search, startedAt: daysAgo(offset), page: 1, pages: 2 },
      { problem: null, listings: [[listing.domain, 'other-offer', 'rent']], unread: [], hasNextPage: false },
      new Date(daysAgo(offset)),
      { hasNextPages: true, isRefused: false },
    );
    await collections.recordPage(
      { search, startedAt: daysAgo(offset), page: 2, pages: 2 },
      { problem: null, listings: [], unread: [], hasNextPage: false },
      new Date(daysAgo(offset)),
      { hasNextPages: true, isRefused: false },
    );
  }
  await client.execute({
    sql: 'UPDATE home_sources SET last_seen_at = ? WHERE listing_id = ?',
    args: [daysAgo(7), listing.listingId],
  });
  await permissions.rebuildCache();
  await collections.recordPage(
    { search, startedAt: daysAgo(3), page: 1, pages: 2 },
    { problem: null, listings: [[listing.domain, 'other-offer', 'rent']], unread: [], hasNextPage: false },
    new Date(daysAgo(3)),
    { hasNextPages: true, isRefused: false },
  );
  await collections.recordPage(
    { search, startedAt: daysAgo(3), page: 2, pages: 2 },
    { problem: null, listings: [], unread: [], hasNextPage: false },
    new Date(daysAgo(3)),
    { hasNextPages: true, isRefused: false },
  );

  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1')).rows, []);
});

test('an expired permission or age cutoff hides a cached row without any rebuild', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  await insertJson(client, 'encaja_homes_cache', [
    {
      code: 'active_ok',
      url: 'https://one.example.test/ok',
      rent_amount: 1500,
      rent_currency: 'PEN',
      last_seen_at: daysAgo(6),
      permitted_from: day(-1),
      permitted_until: day(0),
    },
    {
      code: 'expired_perm',
      url: 'https://one.example.test/exp',
      rent_amount: 1500,
      rent_currency: 'PEN',
      last_seen_at: daysAgo(1),
      permitted_from: day(-10),
      permitted_until: day(-1),
    },
    {
      code: 'too_old',
      url: 'https://one.example.test/old',
      rent_amount: 1500,
      rent_currency: 'PEN',
      last_seen_at: daysAgo(8),
      permitted_from: day(-10),
      permitted_until: day(10),
    },
  ]);

  assert.deepEqual((await read(client, 'SELECT code FROM encaja_homes_v1 ORDER BY code')).rows, [
    { code: 'active_ok' },
  ]);
});

function sampleListing(overrides: Partial<RealEstateListing> = {}): RealEstateListing {
  return {
    domain: 'one.example.test',
    listingId: 'offer-1',
    url: 'https://one.example.test/offer-1',
    operation: 'rent',
    propertyType: 'apartment',
    price: { amount: 2200, currency: 'PEN', usdAmount: null },
    maintenance: null,
    areaM2: 75,
    builtAreaM2: null,
    ageYears: null,
    saleCondition: null,
    bedrooms: 2,
    bathrooms: 1,
    district: 'Miraflores',
    address: 'Av. Inventada 10, dpto 201',
    addressKey: 'miraflores|av|inventada|10|201',
    balcony: true,
    parking: null,
    petsAllowed: null,
    furnished: true,
    fridge: null,
    washingMachine: null,
    publishedAt: null,
    rentalUnit: 'whole_home',
    roommateOption: null,
    rentalEvidence: null,
    bathroomType: null,
    maxOccupants: null,
    currentHousemates: null,
    tenantPreference: null,
    billsIncluded: null,
    billsCovered: null,
    billsCoveredBy: null,
    minimumStayMonths: null,
    visitorsAllowed: null,
    smokingAllowed: null,
    sharedAreas: null,
    ...overrides,
  };
}

test('correctListings, link splits and partial delists keep cached rows and bounds accurate', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  const searchOne = 'https://one.example.test/rent';
  const searchTwo = 'https://two.example.test/rent';
  const permissions = new TursoPermissionStore(client);
  let nextId = 0;
  const homes = new TursoHomeStore(client, () => `home_test_${++nextId}`);
  const collections = new TursoCollectionStore(client, COLLECTION_SETTINGS);
  const observed = daysAgo(5);
  const later = daysAgo(1);

  await permissions.replace(
    [
      { search: searchOne, startsOn: day(-10), endsOn: day(2) },
      { search: searchTwo, startsOn: day(-10), endsOn: day(20) },
    ],
    [],
    [],
  );

  const first = sampleListing();
  await homes.saveListings([first], new Date(observed));
  await collections.recordPage(
    { search: searchOne, startedAt: observed, page: 1, pages: 2 },
    { problem: null, listings: [[first.domain, first.listingId, 'rent']], unread: [], hasNextPage: false },
    new Date(observed),
    { hasNextPages: true, isRefused: false },
  );

  await homes.correctListings([{ ...first, price: { amount: 2350, currency: 'PEN', usdAmount: null } }], new Date(observed));
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual((await read(client, 'SELECT code, rent_amount FROM encaja_homes_v1')).rows, [
    { code: 'home_test_1', rent_amount: 2350 },
  ]);

  const second = sampleListing({
    domain: 'two.example.test',
    listingId: 'offer-2',
    url: 'https://two.example.test/offer-2',
    price: { amount: 2350, currency: 'PEN', usdAmount: null },
  });
  await homes.saveListings([second], new Date(later));
  await collections.recordPage(
    { search: searchTwo, startedAt: later, page: 1, pages: 2 },
    { problem: null, listings: [[second.domain, second.listingId, 'rent']], unread: [], hasNextPage: false },
    new Date(later),
    { hasNextPages: true, isRefused: false },
  );
  assert.deepEqual(
    (await read(client, 'SELECT code, url, permitted_until FROM encaja_homes_cache ORDER BY code')).rows,
    [{ code: 'home_test_1', url: first.url, permitted_until: day(2) }],
  );

  await homes.saveListings([{ ...second, areaM2: 120 }], new Date(daysAgo(0)));
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual(
    (await read(client, 'SELECT code, url, area_m2, permitted_until FROM encaja_homes_cache ORDER BY code')).rows,
    [
      { code: 'home_test_1', url: first.url, area_m2: 75, permitted_until: day(2) },
      { code: 'home_test_2', url: second.url, area_m2: 120, permitted_until: day(20) },
    ],
  );

  const third = sampleListing({
    domain: 'two.example.test',
    listingId: 'offer-3',
    url: 'https://two.example.test/offer-3',
    price: { amount: 2350, currency: 'PEN', usdAmount: null },
  });
  await homes.saveListings([third], new Date(daysAgo(0)));
  await collections.recordPage(
    { search: searchTwo, startedAt: daysAgo(0), page: 1, pages: 2 },
    { problem: null, listings: [[third.domain, third.listingId, 'rent']], unread: [], hasNextPage: false },
    new Date(daysAgo(0)),
    { hasNextPages: true, isRefused: false },
  );
  for (const offset of [4, 3, 2, 1]) {
    await collections.recordPage(
      { search: searchOne, startedAt: daysAgo(offset), page: 1, pages: 2 },
      { problem: null, listings: [['one.example.test', 'unrelated', 'rent']], unread: [], hasNextPage: false },
      new Date(daysAgo(offset)),
      { hasNextPages: true, isRefused: false },
    );
    await collections.recordPage(
      { search: searchOne, startedAt: daysAgo(offset), page: 2, pages: 2 },
      { problem: null, listings: [], unread: [], hasNextPage: false },
      new Date(daysAgo(offset)),
      { hasNextPages: true, isRefused: false },
    );
  }
  assert.equal((await permissions.read()).cacheDirty, false);
  assert.deepEqual(
    (await read(client, "SELECT code, url, permitted_until FROM encaja_homes_cache WHERE code = 'home_test_1'")).rows,
    [{ code: 'home_test_1', url: third.url, permitted_until: day(20) }],
  );
});

test('every update and delete trigger flips dirty so live fallback takes over', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  const search = 'https://one.example.test/rent';
  const permissions = new TursoPermissionStore(client);
  await permissions.replace([{ search, startsOn: day(-10), endsOn: day(10) }], [], []);
  await insertJson(client, 'homes', [
    {
      home_id: 'trig_home',
      operation: 'rent',
      property_type: 'apartment',
      rental_unit: 'whole_home',
      price_amount: 1800,
      price_currency: 'PEN',
      active: 1,
      first_seen_at: daysAgo(1),
      last_seen_at: daysAgo(0),
    },
  ]);
  await insertJson(client, 'home_sources', [
    {
      domain: 'one.example.test',
      listing_id: 'trig_1',
      home_id: 'trig_home',
      url: 'https://one.example.test/trig_1',
      active: 1,
      first_seen_at: daysAgo(1),
      last_seen_at: daysAgo(0),
    },
  ]);
  await insertJson(client, 'home_source_searches', [
    { domain: 'one.example.test', listing_id: 'trig_1', search },
  ]);

  const cases: Array<{ label: string; sql: string; args?: InValue[]; expected: string[] }> = [
    {
      label: 'homes UPDATE',
      sql: "UPDATE homes SET active = 0 WHERE home_id = 'trig_home'",
      expected: [],
    },
    {
      label: 'home_sources UPDATE',
      sql: "UPDATE home_sources SET url = 'https://one.example.test/trig_2' WHERE listing_id = 'trig_1'",
      expected: ['trig_home'],
    },
    {
      label: 'home_source_searches UPDATE',
      sql: "UPDATE home_source_searches SET search = 'https://other.example.test/rent' WHERE listing_id = 'trig_1'",
      expected: [],
    },
    {
      label: 'search_permissions UPDATE',
      sql: 'UPDATE search_permissions SET ends_on = ? WHERE search = ?',
      args: [day(-1), search],
      expected: [],
    },
    {
      label: 'home_source_searches DELETE',
      sql: "DELETE FROM home_source_searches WHERE listing_id = 'trig_1'",
      expected: [],
    },
    {
      label: 'home_sources DELETE',
      sql: "DELETE FROM home_sources WHERE listing_id = 'trig_1'",
      expected: [],
    },
    {
      label: 'homes DELETE',
      sql: "DELETE FROM homes WHERE home_id = 'trig_home'",
      expected: [],
    },
  ];

  for (const item of cases) {
    await permissions.replace([{ search, startsOn: day(-10), endsOn: day(10) }], [], []);
    await client.execute('UPDATE homes SET active = 1 WHERE home_id = \'trig_home\'');
    await permissions.rebuildCache();
    assert.equal((await permissions.read()).cacheDirty, false, item.label);

    await client.execute({ sql: item.sql, args: item.args ?? [] });

    assert.equal((await permissions.read()).cacheDirty, true, item.label);
    assert.deepEqual(
      (await read(client, 'SELECT code FROM encaja_homes_v1')).rows.map(({ code }) => code),
      item.expected,
      item.label,
    );
  }
});