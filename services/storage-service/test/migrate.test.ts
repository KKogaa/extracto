import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { normalizeListings } from '../src/services/listing-normalizer';
import type { RealEstateListing } from '../src/types/real-estate.types';
import { createTursoClient } from '../src/turso/client';
import { TursoHomeStore } from '../src/turso/home-store';
import { assertMigrated, migrate } from '../src/turso/migrate';
import { Migration, MIGRATIONS } from '../src/turso/migrations';
import { addAdvert } from './match-database';

const HOMES_COLUMNS: Record<Exclude<keyof RealEstateListing, 'listingId' | 'domain' | 'url'>, string[]> = {
  operation: ['operation'],
  propertyType: ['property_type'],
  price: ['price_amount', 'price_currency', 'price_usd_amount'],
  maintenance: ['maintenance_included', 'maintenance_amount', 'maintenance_currency'],
  areaM2: ['area_m2'],
  bedrooms: ['bedrooms'],
  bathrooms: ['bathrooms'],
  district: ['district'],
  balcony: ['balcony'],
  parking: ['parking'],
  petsAllowed: ['pets_allowed'],
  furnished: ['furnished'],
  fridge: ['fridge'],
  washingMachine: ['washing_machine'],
  publishedAt: ['published_at'],
  rentalUnit: ['rental_unit'],
  roommateOption: ['roommate_option'],
  rentalEvidence: ['rental_evidence_source', 'rental_evidence'],
  bathroomType: ['bathroom_type'],
  maxOccupants: ['max_occupants'],
  currentHousemates: ['current_housemates'],
  tenantPreference: ['tenant_preference'],
  billsIncluded: ['bills_included'],
  billsCovered: ['bills_covered'],
  billsCoveredBy: ['bills_covered_by'],
  minimumStayMonths: ['minimum_stay_months'],
  visitorsAllowed: ['visitors_allowed'],
  smokingAllowed: ['smoking_allowed'],
  sharedAreas: ['shared_areas'],
  address: ['address'],
  addressKey: ['address_key'],
};

async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  return client;
}

async function migratedDatabase(t: TestContext): Promise<Client> {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS);
  return client;
}

async function schemaOf(client: Client) {
  const { rows } = await client.execute('SELECT type, name, sql FROM sqlite_schema ORDER BY name');
  return rows.map((row) => ({ ...row }));
}

function insertHome(client: Client, facts: Record<string, InValue>) {
  const row = {
    home_id: 'inventedhome',
    operation: 'rent',
    property_type: 'apartment',
    rental_unit: 'whole_home',
    active: 1,
    first_seen_at: '2026-01-01T00:00:00.000Z',
    last_seen_at: '2026-01-01T00:00:00.000Z',
    ...facts,
  };
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO homes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}

test('homes has a column for every listing fact', async (t) => {
  const client = await migratedDatabase(t);

  const { rows } = await client.execute("SELECT name FROM pragma_table_info('homes')");

  const columns = new Set(rows.map(({ name }) => name));
  const missing = Object.values(HOMES_COLUMNS).flat().filter((column) => !columns.has(column));
  assert.deepEqual(missing, []);
});

test('a room with bedrooms or bathrooms is refused', async (t) => {
  const client = await migratedDatabase(t);
  const roommate = { roommate_option: 1, rental_evidence_source: 'words', rental_evidence: 'roommate' };

  for (const room of [
    { rental_unit: 'private_room', bedrooms: 1 },
    { rental_unit: 'shared_room', bathrooms: 1 },
    { rental_unit: 'unknown', ...roommate, bedrooms: 2 },
  ]) {
    await assert.rejects(insertHome(client, room), /CHECK constraint failed/);
  }
  await insertHome(client, { rental_unit: 'private_room' });
});

test('a roommate flag without evidence is refused', async (t) => {
  const client = await migratedDatabase(t);

  await assert.rejects(insertHome(client, { roommate_option: 0 }), /CHECK constraint failed/);
  await insertHome(client, { roommate_option: 0, rental_evidence: 'monoambiente' });
});

test('an empty database gets every table, and a second run changes nothing', async (t) => {
  const client = await emptyDatabase(t);

  assert.deepEqual(await migrate(client, MIGRATIONS), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
  const schema = await schemaOf(client);
  assert.deepEqual(await migrate(client, MIGRATIONS), []);

  assert.deepEqual(await schemaOf(client), schema);
  assert.deepEqual(
    schema.filter(({ type }) => type === 'table').map(({ name }) => name),
    [
      'advert_pages',
      'advert_sites',
      'collection_pages',
      'collections',
      'encaja_cache_state',
      'encaja_homes_cache',
      'encaja_rooms_cache',
      'encaja_sales_cache',
      'home_joins',
      'home_prices',
      'home_source_searches',
      'home_sources',
      'homes',
      'homes_kept_apart',
      'listing_photos',
      'photo_copies',
      'photo_copy_failures',
      'photo_copy_permissions',
      'photo_copy_sites',
      'photo_permissions',
      'photo_takedowns',
      'product_prices',
      'products',
      'project_photo_takedowns',
      'project_photos',
      'project_searches',
      'projects',
      'run_summaries',
      'schema_migrations',
      'search_permissions',
    ],
  );
});

test('a migration that fails halfway applies nothing and is named', async (t) => {
  const client = await emptyDatabase(t);
  const broken: Migration = {
    version: 1,
    name: '001-broken',
    statements: ['CREATE TABLE first_half (id TEXT)', 'CREATE TABLE ('],
  };

  await assert.rejects(migrate(client, [broken]), /^Error: Migration 001-broken failed: /);

  assert.deepEqual(await schemaOf(client), []);
});

test('the check names a missing migration and changes nothing', async (t) => {
  const client = await migratedDatabase(t);
  const later: Migration = { version: 22, name: '022-later', statements: ['CREATE TABLE later (id TEXT)'] };
  const schema = await schemaOf(client);

  await assert.rejects(assertMigrated(client, [...MIGRATIONS, later]), /missing migrations: 022-later\./);

  assert.deepEqual(await schemaOf(client), schema);
  await assertMigrated(client, MIGRATIONS);
});

test('the check leaves an empty database empty', async (t) => {
  const client = await emptyDatabase(t);

  await assert.rejects(assertMigrated(client, MIGRATIONS), /001-initial/);

  assert.deepEqual(await schemaOf(client), []);
});

test('migration 004 adds an empty address column and leaves existing homes and encaja_homes_v1 unchanged', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 3));
  const now = new Date().toISOString();
  await insertHome(client, {
    price_amount: 1500,
    price_currency: 'PEN',
    district: 'Valle Inventado',
    first_seen_at: now,
    last_seen_at: now,
  });
  await client.execute({
    sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
      VALUES ('example.test', '1', 'inventedhome', 'https://example.test/1', 1, ?, ?)`,
    args: [now, now],
  });
  await client.execute(
    `INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('example.test', '1', 'example.test/rent')`,
  );
  await client.execute(
    `INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')`,
  );

  const viewBefore = await client.execute('SELECT * FROM encaja_homes_v1');
  const homesBefore = (await client.execute('SELECT * FROM homes')).rows.map((row) => ({ ...row }));

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 6)), [4, 5, 6]);

  const viewAfter = await client.execute('SELECT * FROM encaja_homes_v1');
  const homesAfter = (await client.execute('SELECT * FROM homes')).rows.map((row) => ({ ...row }));
  assert.deepEqual(viewAfter.columns, viewBefore.columns);
  assert.deepEqual(viewAfter.rows, viewBefore.rows);
  assert.deepEqual(homesAfter, homesBefore.map((row) => ({ ...row, address: null })));
});

test('migration 007 adds the address to encaja_homes_v1 and keeps the rows and columns of a filled database', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 6));
  const now = new Date().toISOString();
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  for (const [id, address] of [['a-with', 'Av. Inventada 123'], ['b-without', null]] as const) {
    await insertHome(client, { home_id: id, price_amount: 1500, price_currency: 'PEN', address, first_seen_at: now, last_seen_at: now });
    await client.execute({
      sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES ('example.test', ?, ?, 'https://example.test/x', 1, ?, ?)`,
      args: [id, id, now, now],
    });
    await client.execute({
      sql: "INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('example.test', ?, 'example.test/rent')",
      args: [id],
    });
  }
  const readView = async () => {
    const { columns, rows } = await client.execute('SELECT * FROM encaja_homes_v1 ORDER BY code');
    return { columns, rows: rows.map((row) => ({ ...row })) };
  };
  const before = await readView();

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 7)), [7]);

  const after = await readView();
  assert.deepEqual(after.columns, [...before.columns, 'address']);
  assert.deepEqual(after.rows, [
    { ...before.rows[0], address: 'Av. Inventada 123' },
    { ...before.rows[1], address: null },
  ]);
});

test('migration 005 can be applied before 004 and 004 applies afterwards', async (t) => {
  const client = await emptyDatabase(t);
  const withoutFourth = MIGRATIONS.slice(0, 14).filter(({ version }) => version !== 4);

  assert.deepEqual(await migrate(client, withoutFourth), [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.deepEqual(await migrate(client, MIGRATIONS), [4, 15, 16, 17, 18, 19, 20, 21]);
  await assertMigrated(client, MIGRATIONS);
});

test('migration 008 adds the photo view and leaves encaja_homes_v1 and past collections unchanged', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 7));
  await client.execute(
    `INSERT INTO collections (search, started_at, pages, state)
      VALUES ('example.test/rent', '2026-01-01T00:00:00.000Z', 1, 'complete')`,
  );
  const read = async (table: string) => (await client.execute(`SELECT * FROM ${table}`)).rows.map((row) => ({ ...row }));
  const homesView = async () => (await schemaOf(client)).find(({ name }) => name === 'encaja_homes_v1');
  const [collection] = await read('collections');
  const viewBefore = await homesView();

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 8)), [8]);

  assert.deepEqual(await homesView(), viewBefore);
  assert.deepEqual(await read('collections'), [{ ...collection, photo_counts: null }]);
  const { columns, rows } = await client.execute('SELECT * FROM encaja_home_photos_v1');
  assert.deepEqual([columns, rows.length], [['code', 'position', 'url', 'source'], 0]);
});

test('migration 009 adds encaja_rooms_v1 and keeps encaja_homes_v1 rows, columns, and photos', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 8));
  const now = new Date().toISOString();
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  await client.execute(
    "INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  for (const [id, rentalUnit] of [['whole', 'whole_home'], ['room', 'private_room']] as const) {
    await insertHome(client, {
      home_id: id,
      rental_unit: rentalUnit,
      price_amount: 1500,
      price_currency: 'PEN',
      first_seen_at: now,
      last_seen_at: now,
    });
    await client.execute({
      sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES ('example.test', ?, ?, 'https://example.test/x', 1, ?, ?)`,
      args: [id, id, now, now],
    });
    await client.execute({
      sql: "INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('example.test', ?, 'example.test/rent')",
      args: [id],
    });
    await client.execute({
      sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
        VALUES ('example.test', ?, 1, 'front', 'https://photos.example.test/front.jpg')`,
      args: [id],
    });
  }
  const read = async (sql: string) => {
    const { columns, rows } = await client.execute(sql);
    return { columns, rows: rows.map((row) => ({ ...row })) };
  };
  const homesViewBefore = (await schemaOf(client)).find(({ name }) => name === 'encaja_homes_v1');
  const homesBefore = await read('SELECT * FROM encaja_homes_v1 ORDER BY code');
  const photosBefore = await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 9)), [9]);

  assert.deepEqual((await schemaOf(client)).find(({ name }) => name === 'encaja_homes_v1'), homesViewBefore);
  assert.deepEqual(await read('SELECT * FROM encaja_homes_v1 ORDER BY code'), homesBefore);
  assert.deepEqual(
    (await read('SELECT * FROM encaja_rooms_v1 ORDER BY code')).rows.map(({ code }) => code),
    ['room'],
  );
  assert.deepEqual(
    (await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position')).rows,
    [
      { code: 'room', position: 1, url: 'https://photos.example.test/front.jpg', source: 'example.test' },
      ...photosBefore.rows,
    ],
  );
});

test('migration 010 adds fridge and washing_machine last to both views and keeps rows and photos', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 9));
  const now = new Date().toISOString();
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  await client.execute(
    "INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  for (const [id, rentalUnit] of [['whole', 'whole_home'], ['room', 'private_room']] as const) {
    await insertHome(client, {
      home_id: id,
      rental_unit: rentalUnit,
      price_amount: 1500,
      price_currency: 'PEN',
      first_seen_at: now,
      last_seen_at: now,
    });
    await client.execute({
      sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES ('example.test', ?, ?, 'https://example.test/x', 1, ?, ?)`,
      args: [id, id, now, now],
    });
    await client.execute({
      sql: "INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('example.test', ?, 'example.test/rent')",
      args: [id],
    });
    await client.execute({
      sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
        VALUES ('example.test', ?, 1, 'front', 'https://photos.example.test/front.jpg')`,
      args: [id],
    });
  }
  const read = async (sql: string) => {
    const { columns, rows } = await client.execute(sql);
    return { columns, rows: rows.map((row) => ({ ...row })) };
  };
  const homesBefore = await read('SELECT * FROM encaja_homes_v1 ORDER BY code');
  const roomsBefore = await read('SELECT * FROM encaja_rooms_v1 ORDER BY code');
  const photosBefore = await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 10)), [10]);

  const homesAfter = await read('SELECT * FROM encaja_homes_v1 ORDER BY code');
  const roomsAfter = await read('SELECT * FROM encaja_rooms_v1 ORDER BY code');
  assert.deepEqual(homesAfter.columns, [...homesBefore.columns, 'fridge', 'washing_machine']);
  assert.deepEqual(
    homesAfter.rows,
    homesBefore.rows.map((row) => ({ ...row, fridge: null, washing_machine: null })),
  );
  assert.deepEqual(roomsAfter.columns, [...roomsBefore.columns, 'fridge', 'washing_machine']);
  assert.deepEqual(
    roomsAfter.rows,
    roomsBefore.rows.map((row) => ({ ...row, fridge: null, washing_machine: null })),
  );
  assert.deepEqual(await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position'), photosBefore);
});

test('migration 011 keeps every home, link and view row, and the version before it can still write', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 10));
  const now = new Date().toISOString();
  const addLink = (listingId: string, homeId: string) =>
    client.batch(
      [
        {
          sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
            VALUES ('example.test', ?, ?, 'https://example.test/x', 1, ?, ?)`,
          args: [listingId, homeId, now, now],
        },
        {
          sql: "INSERT INTO home_source_searches (domain, listing_id, search) VALUES ('example.test', ?, 'example.test/rent')",
          args: [listingId],
        },
      ],
      'write',
    );
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  for (const [id, facts] of [
    ['whole', { rental_unit: 'whole_home' }],
    ['room', { rental_unit: 'private_room' }],
    ['bought', { operation: 'sale' }],
  ] as const) {
    await insertHome(client, {
      home_id: id,
      price_amount: 1500,
      price_currency: 'PEN',
      first_seen_at: now,
      last_seen_at: now,
      ...facts,
    });
    await addLink(`advert-${id}`, id);
  }
  const read = async (sql: string) => (await client.execute(sql)).rows.map((row) => ({ ...row }));
  const stored = () =>
    Promise.all([
      read('SELECT * FROM homes ORDER BY home_id'),
      read('SELECT domain, listing_id, home_id, url, active FROM home_sources ORDER BY listing_id'),
      read('SELECT * FROM encaja_homes_v1 ORDER BY code'),
      read('SELECT * FROM encaja_rooms_v1 ORDER BY code'),
    ]);
  const before = await stored();
  assert.deepEqual(before.map(({ length }) => length), [3, 3, 1, 1]);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 11)), [11]);

  assert.deepEqual(await stored(), before);
  await addLink('advert-later', 'whole');
  assert.deepEqual(await read('SELECT listing_id, advert_id FROM home_sources ORDER BY listing_id'), [
    { listing_id: 'advert-bought', advert_id: 'advert-bought' },
    { listing_id: 'advert-later', advert_id: 'advert-later' },
    { listing_id: 'advert-room', advert_id: 'advert-room' },
    { listing_id: 'advert-whole', advert_id: 'advert-whole' },
  ]);
});

test('migration 012 adds nullable sale columns and encaja_sales_v1 without changing rental views', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 11));
  const now = new Date().toISOString();
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  await client.execute(
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('example.test/sale', '2020-01-01', '2099-12-31')",
  );
  await client.execute(
    "INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')",
  );
  await client.execute(
    "INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('example.test/sale', '2020-01-01', '2099-12-31')",
  );
  for (const [id, search, facts] of [
    ['whole', 'example.test/rent', { rental_unit: 'whole_home', price_amount: 1500 }],
    ['room', 'example.test/rent', { rental_unit: 'private_room', price_amount: 900 }],
    ['bought', 'example.test/sale', { operation: 'sale', price_amount: 180000, price_currency: 'USD' }],
  ] as const) {
    await insertHome(client, {
      home_id: id,
      price_currency: 'PEN',
      first_seen_at: now,
      last_seen_at: now,
      ...facts,
    });
    await client.batch(
      [
        {
          sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
            VALUES ('example.test', ?, ?, 'https://example.test/x', 1, ?, ?)`,
          args: [id, id, now, now],
        },
        {
          sql: 'INSERT INTO home_source_searches (domain, listing_id, search) VALUES (\'example.test\', ?, ?)',
          args: [id, search],
        },
        {
          sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
            VALUES ('example.test', ?, 1, 'front', 'https://photos.example.test/front.jpg')`,
          args: [id],
        },
      ],
      'write',
    );
  }
  const read = async (sql: string) => {
    const { columns, rows } = await client.execute(sql);
    return { columns, rows: rows.map((row) => ({ ...row })) };
  };
  const homesViewBefore = (await schemaOf(client)).find(({ name }) => name === 'encaja_homes_v1');
  const roomsViewBefore = (await schemaOf(client)).find(({ name }) => name === 'encaja_rooms_v1');
  const homesBefore = await read('SELECT * FROM encaja_homes_v1 ORDER BY code');
  const roomsBefore = await read('SELECT * FROM encaja_rooms_v1 ORDER BY code');
  const photosBefore = await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 14)), [12, 13, 14]);

  assert.deepEqual((await schemaOf(client)).find(({ name }) => name === 'encaja_homes_v1'), homesViewBefore);
  assert.deepEqual((await schemaOf(client)).find(({ name }) => name === 'encaja_rooms_v1'), roomsViewBefore);
  assert.deepEqual(await read('SELECT * FROM encaja_homes_v1 ORDER BY code'), homesBefore);
  assert.deepEqual(await read('SELECT * FROM encaja_rooms_v1 ORDER BY code'), roomsBefore);
  assert.deepEqual(
    (await read('SELECT code, built_area_m2, age_years, sale_condition FROM encaja_sales_v1 ORDER BY code')).rows,
    [{ code: 'bought', built_area_m2: null, age_years: null, sale_condition: null }],
  );
  assert.deepEqual(
    (await read('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position')).rows,
    [
      { code: 'bought', position: 1, url: 'https://photos.example.test/front.jpg', source: 'example.test' },
      ...photosBefore.rows,
    ],
  );
  await insertHome(client, { home_id: 'legacy-writer', price_amount: 1400, price_currency: 'PEN' });
});

test('migration 013 only adds the project tables and encaja_projects_v1', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 12));
  const before = await schemaOf(client);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 13)), [13]);

  const after = await schemaOf(client);
  const names = new Set(before.map(({ name }) => name));
  assert.deepEqual(after.filter(({ name }) => names.has(name)), before);
  assert.deepEqual(
    after.filter(({ name }) => !names.has(name)).map(({ name }) => String(name)).filter((name) => !name.startsWith('sqlite_')).sort(),
    ['encaja_projects_v1', 'project_searches', 'projects'],
  );
});

test('migration 016 keeps the photos and permissions of a filled database, and copies nothing', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 15));
  const now = new Date().toISOString();
  await insertHome(client, { price_amount: 1500, price_currency: 'PEN', first_seen_at: now, last_seen_at: now });
  await client.batch([
    {
      sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES ('example.test', '1', 'inventedhome', 'https://example.test/1', 1, ?, ?)`,
      args: [now, now],
    },
    `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
      VALUES ('example.test', '1', 1, 'front', 'https://photos.example.test/front.jpg')`,
    `INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('example.test/rent', '2020-01-01', '2099-12-31')`,
  ]);
  const read = async (table: string) => (await client.execute(`SELECT * FROM ${table}`)).rows.map((row) => ({ ...row }));
  const [photos, permissions] = [await read('listing_photos'), await read('photo_permissions')];

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 16)), [16]);

  assert.deepEqual(await read('listing_photos'), photos.map((row) => ({ ...row, added_at: null })));
  assert.deepEqual(await read('photo_permissions'), permissions);
  assert.deepEqual([await read('photo_copy_permissions'), await read('photo_copies')], [[], []]);
});

test('migration 019 keeps every row of the views, and the statements of the version before it still work', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 18));
  const permitted = ['example.test/rent', '2020-01-01', '2099-12-31'];
  for (const table of ['search_permissions', 'photo_permissions']) {
    await client.execute({ sql: `INSERT INTO ${table} (search, starts_on, ends_on) VALUES (?, ?, ?)`, args: permitted });
  }
  const now = new Date();
  const save = (listingId: string, operation: 'rent' | 'sale') =>
    new TursoHomeStore(client).saveListings(
      normalizeListings([
        {
          listingId,
          operation,
          domain: 'example.test',
          url: `https://example.test/${listingId}`,
          propertyType: 'apartment',
          rentalUnit: 'whole_home',
          bedrooms: 2,
          price: operation === 'rent' ? { amount: 1500, currency: 'PEN' } : { amount: 120000, currency: 'USD' },
        },
      ]).listings,
      now,
    );
  const allowAll = () =>
    client.batch([
      `INSERT INTO home_source_searches (domain, listing_id, search)
        SELECT domain, listing_id, 'example.test/rent' FROM home_sources WHERE true ON CONFLICT DO NOTHING`,
      `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
        SELECT domain, listing_id, 1, 'front', 'https://photos.example.test/front.jpg' FROM home_sources
        WHERE true ON CONFLICT DO NOTHING`,
    ]);
  const views = ['encaja_homes_v1', 'encaja_rooms_v1', 'encaja_sales_v1', 'encaja_home_photos_v1'];
  const readViews = async () => {
    const results = await client.batch(views.map((view) => `SELECT * FROM ${view} ORDER BY code`));
    return results.map(({ columns, rows }) => ({ columns, rows: rows.map((row) => ({ ...row })) }));
  };
  await save('rental', 'rent');
  await save('sale', 'sale');
  await allowAll();
  const before = await readViews();
  assert.deepEqual(before.map(({ rows }) => rows.length), [1, 0, 1, 2]);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 19)), [19]);

  assert.deepEqual(await readViews(), before);
  await assertMigrated(client, MIGRATIONS.slice(0, 18));
  await insertHome(client, { home_id: 'written-by-the-version-before' });
  await save('rental', 'rent');
  await save('later', 'rent');
  await allowAll();
  const [homes] = await readViews();
  assert.equal(homes.rows.length, 2);
  assert.deepEqual((await client.execute('SELECT * FROM encaja_home_codes_v1')).rows, []);
});

test('migration 020 keeps every copy, and the copier of the version before it can still write', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 19));
  const now = '2026-01-02T00:00:00.000Z';
  const startCopy = (copyId: string) =>
    client.execute({
      sql: `INSERT INTO photo_copies (copy_id, domain, photo_key, state, bytes, changed_at)
        VALUES (?, ?, ?, 'uploading', ?, ?)`,
      args: [copyId, 'example.test', copyId, 9, now],
    });
  const finishCopy = (copyId: string) =>
    client.execute({ sql: "UPDATE photo_copies SET state = 'copied', changed_at = ? WHERE copy_id = ?", args: [now, copyId] });
  const copyIdOf = (digit: string) => digit.repeat(32);
  const copies = async () => (await client.execute('SELECT * FROM photo_copies ORDER BY copy_id')).rows.map((row) => ({ ...row }));
  await startCopy(copyIdOf('a'));
  await finishCopy(copyIdOf('a'));
  const before = await copies();
  const withoutHash = { phash: null, dhash: null, hash_state: null };

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 20)), [20]);

  assert.deepEqual(await copies(), before.map((copy) => ({ ...copy, ...withoutHash })));
  await assertMigrated(client, MIGRATIONS.slice(0, 19));
  await startCopy(copyIdOf('b'));
  await finishCopy(copyIdOf('b'));
  await client.execute({
    sql: `UPDATE photo_copies SET state = 'deleting', changed_at = ?
      WHERE state = 'copied' AND copy_id IN (SELECT value FROM json_each(?))`,
    args: [now, JSON.stringify([copyIdOf('a')])],
  });
  await client.execute({ sql: "DELETE FROM photo_copies WHERE copy_id = ? AND state = 'deleting'", args: [copyIdOf('a')] });
  const [copy, ...others] = await copies();
  assert.deepEqual([copy.copy_id, copy.state, copy.hash_state, others.length], [copyIdOf('b'), 'copied', null, 0]);
  await assert.rejects(client.execute("UPDATE photo_copies SET hash_state = 'other'"), /CHECK constraint failed/);
});

test('migration 021 keeps the views of homes with one advert, and the version before it still works', async (t) => {
  const client = await emptyDatabase(t);
  await migrate(client, MIGRATIONS.slice(0, 20));
  await addAdvert(client, 'example.test', 'inventedhome', { last_seen_at: new Date().toISOString() }, ['front', 'back']);
  await client.batch([
    `INSERT INTO home_source_searches (domain, listing_id, search)
      VALUES ('example.test', 'inventedhome', 'example.test/rent')`,
    ...['search_permissions', 'photo_permissions', 'photo_copy_permissions'].map(
      (table) => `INSERT INTO ${table} (search, starts_on, ends_on)
        VALUES ('example.test/rent', '2020-01-01', '2099-12-31')`,
    ),
    `INSERT INTO photo_copies (copy_id, domain, photo_key, state, bytes, changed_at)
      VALUES ('${'a'.repeat(32)}', 'example.test', 'back', 'copied', 1, '2026-01-02T00:00:00.000Z')`,
  ]);
  const read = async () => {
    const { columns, rows } = await client.execute('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');
    return { columns, rows: rows.map((row) => ({ ...row })) };
  };
  const before = await read();
  assert.deepEqual(before.rows.map(({ copy_id }) => copy_id), [null, 'a'.repeat(32)]);

  assert.deepEqual(await migrate(client, MIGRATIONS.slice(0, 21)), [21]);

  assert.deepEqual(await read(), before);
  await assertMigrated(client, MIGRATIONS.slice(0, 20));
});
