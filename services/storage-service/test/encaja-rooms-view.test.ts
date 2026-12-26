import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

type Facts = Record<string, InValue>;

const SEARCH = 'https://one.example.test/search';
const OTHER_SEARCH = 'https://two.example.test/search';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const day = (offset: number) => ago(-offset * DAY_MS).slice(0, 10);

async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return client;
}

async function permittedDatabase(t: TestContext): Promise<Client> {
  const client = await emptyDatabase(t);
  await permit(client, SEARCH);
  return client;
}

function insert(client: Client, table: string, row: Facts) {
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}

function permit(client: Client, search: string, startsOn = day(-30), endsOn = day(30)) {
  return insert(client, 'search_permissions', { search, starts_on: startsOn, ends_on: endsOn });
}

async function addLink(client: Client, homeId: string, search: string | null, facts: Facts = {}) {
  const domain = new URL(search ?? SEARCH).hostname;
  const seen = ago(MINUTE_MS);
  const url = `https://${domain}/${homeId}`;
  const link = { domain, listing_id: homeId, home_id: homeId, url, active: 1, first_seen_at: seen, last_seen_at: seen };
  await insert(client, 'home_sources', { ...link, ...facts });
  if (search) await insert(client, 'home_source_searches', { domain, listing_id: homeId, search });
}

async function addRoom(client: Client, homeId: string, facts: Facts = {}, link: Facts = {}) {
  const seen = ago(MINUTE_MS);
  await insert(client, 'homes', {
    home_id: homeId,
    operation: 'rent',
    property_type: 'room',
    price_amount: 1200,
    price_currency: 'PEN',
    rental_unit: 'private_room',
    active: 1,
    first_seen_at: seen,
    last_seen_at: seen,
    ...facts,
  });
  await addLink(client, homeId, SEARCH, link);
}

async function readView(client: Client) {
  const { rows } = await client.execute('SELECT * FROM encaja_rooms_v1 ORDER BY code');
  return rows.map((row) => ({ ...row }));
}

async function codes(client: Client) {
  return (await readView(client)).map(({ code }) => code);
}

test('a permitted private room has one row with the documented columns and no bedrooms', async (t) => {
  const client = await permittedDatabase(t);
  const lastSeenAt = ago(MINUTE_MS);
  await addRoom(client, 'full', {
    price_amount: 1200.456,
    maintenance_included: 0,
    maintenance_amount: 150,
    maintenance_currency: 'PEN',
    bills_included: 'some',
    bills_covered: 'water',
    bills_covered_by: 'rent',
    area_m2: 18.234,
    district: 'San Isidro',
    balcony: 0,
    parking: 0,
    pets_allowed: 1,
    furnished: 1,
    bathroom_type: 'private',
    max_occupants: 1,
    current_housemates: 2,
    minimum_stay_months: 6,
    tenant_preference: 'solo mujeres',
    address: 'Calle Inventada 123',
    last_seen_at: lastSeenAt,
  });

  assert.deepEqual(await readView(client), [
    {
      code: 'full',
      url: 'https://one.example.test/full',
      rental_unit: 'private_room',
      rent_amount: 1200.46,
      rent_currency: 'PEN',
      maintenance_included: 0,
      maintenance_amount: 150,
      maintenance_currency: 'PEN',
      bills_included: 'some',
      bills_covered: 'water',
      bills_covered_by: 'rent',
      area_m2: 18.23,
      district: 'San Isidro',
      balcony: 0,
      parking: 0,
      pets_allowed: 1,
      furnished: 1,
      bathroom_type: 'private',
      max_occupants: 1,
      current_housemates: 2,
      minimum_stay_months: 6,
      tenant_preference: 'solo mujeres',
      last_seen_at: lastSeenAt,
      address: 'Calle Inventada 123',
      fridge: null,
      washing_machine: null,
    },
  ]);
});

test('private, shared, and unknown with roommate_option = 1 are included; other units are left out', async (t) => {
  const client = await permittedDatabase(t);
  await addRoom(client, 'private', { rental_unit: 'private_room' });
  await addRoom(client, 'shared', { rental_unit: 'shared_room' });
  await addRoom(client, 'unknown-roommate', {
    rental_unit: 'unknown',
    roommate_option: 1,
    rental_evidence_source: 'words',
    rental_evidence: 'comparto depa',
  });
  await addRoom(client, 'unknown-plain', { rental_unit: 'unknown' });
  await addRoom(client, 'unknown-no-roommate', {
    rental_unit: 'unknown',
    roommate_option: 0,
    rental_evidence_source: 'words',
    rental_evidence: 'oficina',
  });
  await addRoom(client, 'whole', { rental_unit: 'whole_home', property_type: 'apartment' });

  assert.deepEqual(await codes(client), ['private', 'shared', 'unknown-roommate']);
});

test('sales, inactive rooms, rooms older than 7 days, and unpermitted links are left out', async (t) => {
  const client = await permittedDatabase(t);
  await addRoom(client, 'kept');
  await addRoom(client, 'sale', { operation: 'sale' });
  await addRoom(client, 'inactive', { active: 0 });
  await addRoom(client, 'stale', { last_seen_at: ago(7 * DAY_MS + MINUTE_MS) });
  await addRoom(client, 'mixed-permission');
  await addLink(client, 'mixed-permission', OTHER_SEARCH);

  assert.deepEqual(await codes(client), ['kept']);
});

test('tenant_preference keeps only the seven allowed values and hides any other text', async (t) => {
  const client = await permittedDatabase(t);
  const values: [string, string | null][] = [
    ['mujeres', 'mujeres'],
    ['Solo Mujeres', 'solo mujeres'],
    ['hombres', 'hombres'],
    ['solo hombres', 'solo hombres'],
    ['estudiantes', 'estudiantes'],
    ['solo estudiantes', 'solo estudiantes'],
    ['indistinto', 'indistinto'],
    ['profesionales con contacto 999888777', null],
  ];
  for (const [index, [input]] of values.entries()) {
    await addRoom(client, `room-${index}`, { tenant_preference: input });
  }

  assert.deepEqual(
    (await readView(client)).map(({ tenant_preference }) => tenant_preference),
    values.map(([, expected]) => expected),
  );
});

test('contact links and phone-like addresses are null while the room stays', async (t) => {
  const client = await permittedDatabase(t);
  await addRoom(client, 'contact-url', { address: 'Av. Inventada 12' }, { url: 'https://wa.me/51999888777' });
  await addRoom(client, 'phone-address', { address: 'tel 987 654 321' });

  assert.deepEqual(
    (await readView(client)).map(({ code, url, address }) => [code, url, address]),
    [
      ['contact-url', null, 'Av. Inventada 12'],
      ['phone-address', 'https://one.example.test/phone-address', null],
    ],
  );
});

test('fridge and washing_machine are the last columns, hold 1, 0 or null, and are not facts by themselves', async (t) => {
  const client = await permittedDatabase(t);
  await addRoom(client, 'a-stated', { fridge: 1, washing_machine: 0 });
  await addRoom(client, 'b-unstated');
  await addRoom(client, 'c-fridge-only', { price_amount: null, price_currency: null, fridge: 1 });
  await addRoom(client, 'd-washer-only', { price_amount: null, price_currency: null, washing_machine: 0 });

  const rows = await readView(client);

  assert.deepEqual(Object.keys(rows[0]).slice(-2), ['fridge', 'washing_machine']);
  assert.deepEqual(
    rows.map(({ code, fridge, washing_machine }) => [code, fridge, washing_machine]),
    [
      ['a-stated', 1, 0],
      ['b-unstated', null, null],
    ],
  );
});

test('a room with no facts or only utilities and address is left out', async (t) => {
  const client = await permittedDatabase(t);
  await addRoom(client, 'empty', {
    price_amount: null,
    price_currency: null,
    bills_included: 'all',
    bills_covered: 'water',
    bills_covered_by: 'rent',
    address: 'Calle Sin Datos 123',
  });

  assert.deepEqual(await readView(client), []);
});

test('reading the view looks up the searches of a link by index', async (t) => {
  const client = await emptyDatabase(t);

  const { rows } = await client.execute('EXPLAIN QUERY PLAN SELECT * FROM encaja_rooms_v1');

  const plan = rows.map(({ detail }) => String(detail));
  assert.ok(plan.some((step) => step.includes('home_source_searches_listing')), plan.join('\n'));
});
