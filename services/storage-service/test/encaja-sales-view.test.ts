import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

type Facts = Record<string, InValue>;

const SALE_SEARCH = 'https://one.example.test/venta';
const RENT_SEARCH = 'https://one.example.test/alquiler';
const OTHER_SALE_SEARCH = 'https://two.example.test/venta';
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
  await permit(client, SALE_SEARCH);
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
  const domain = new URL(search ?? SALE_SEARCH).hostname;
  const seen = ago(MINUTE_MS);
  const url = `https://${domain}/${homeId}`;
  const link = { domain, listing_id: homeId, home_id: homeId, url, active: 1, first_seen_at: seen, last_seen_at: seen };
  await insert(client, 'home_sources', { ...link, ...facts });
  if (search) await insert(client, 'home_source_searches', { domain, listing_id: homeId, search });
}

async function addHomeWithoutLinks(client: Client, homeId: string, facts: Facts = {}) {
  const seen = ago(MINUTE_MS);
  await insert(client, 'homes', {
    home_id: homeId,
    operation: 'sale',
    property_type: 'apartment',
    price_amount: 180000,
    price_currency: 'USD',
    rental_unit: 'whole_home',
    active: 1,
    first_seen_at: seen,
    last_seen_at: seen,
    ...facts,
  });
}

async function addSale(client: Client, homeId: string, facts: Facts = {}, link: Facts = {}) {
  await addHomeWithoutLinks(client, homeId, facts);
  await addLink(client, homeId, SALE_SEARCH, link);
}

async function readView(client: Client) {
  const { rows } = await client.execute('SELECT * FROM encaja_sales_v1 ORDER BY code');
  return rows.map((row) => ({ ...row }));
}

async function codes(client: Client) {
  return (await readView(client)).map(({ code }) => code);
}

test('a permitted apartment for sale has one row with sale_price_amount and no rent column', async (t) => {
  const client = await permittedDatabase(t);
  await permit(client, OTHER_SALE_SEARCH);
  const lastSeenAt = ago(MINUTE_MS);
  await addHomeWithoutLinks(client, 'full', {
    price_amount: 185000.456,
    maintenance_included: 0,
    maintenance_amount: 350.129,
    maintenance_currency: 'PEN',
    area_m2: 95.456,
    built_area_m2: 80.124,
    age_years: 5,
    sale_condition: 'resale',
    bedrooms: 3,
    district: 'Miraflores',
    balcony: 1,
    parking: 1,
    pets_allowed: 0,
    furnished: 0,
    address: 'Av. Inventada 456, dpto 301',
    last_seen_at: lastSeenAt,
  });
  await addLink(client, 'full', SALE_SEARCH, { first_seen_at: ago(DAY_MS) });
  await addLink(client, 'full', OTHER_SALE_SEARCH, { first_seen_at: ago(2 * DAY_MS) });

  const rows = await readView(client);

  assert.deepEqual(rows, [
    {
      code: 'full',
      url: 'https://two.example.test/full',
      property_type: 'apartment',
      sale_price_amount: 185000.46,
      sale_price_currency: 'USD',
      maintenance_included: 0,
      maintenance_amount: 350.13,
      maintenance_currency: 'PEN',
      area_m2: 95.46,
      built_area_m2: 80.12,
      age_years: 5,
      sale_condition: 'resale',
      bedrooms: 3,
      district: 'Miraflores',
      balcony: 1,
      parking: 1,
      pets_allowed: 0,
      furnished: 0,
      last_seen_at: lastSeenAt,
      address: 'Av. Inventada 456, dpto 301',
    },
  ]);
  assert.ok(!('rent_amount' in rows[0]));
  assert.ok(!('rent_currency' in rows[0]));
});

test('only active whole apartments and houses for sale are returned', async (t) => {
  const client = await permittedDatabase(t);
  await addSale(client, 'apartment', { property_type: 'apartment' });
  await addSale(client, 'house', { property_type: 'house' });
  await addSale(client, 'rent', { operation: 'rent' });
  await addSale(client, 'vacation', { operation: 'vacation_rental' });
  await addSale(client, 'other-op', { operation: 'other' });
  await addSale(client, 'private-room', { rental_unit: 'private_room' });
  await addSale(client, 'shared-room', { rental_unit: 'shared_room' });
  await addSale(client, 'unknown-unit', { rental_unit: 'unknown' });
  await addSale(client, 'office', { property_type: 'office' });
  await addSale(client, 'commercial', { property_type: 'commercial' });
  await addSale(client, 'land', { property_type: 'land' });
  await addSale(client, 'condo', { property_type: 'condo' });
  await addSale(client, 'other-type', { property_type: 'other' });
  await addSale(client, 'delisted', { active: 0, delisted_at: ago(MINUTE_MS) });

  assert.deepEqual(await codes(client), ['apartment', 'house']);
});

test('a sale home with no readable fact is left out, while each sale fact counts', async (t) => {
  const client = await permittedDatabase(t);
  const noPrice = { price_amount: null, price_currency: null };
  await addSale(client, 'no-facts', noPrice);
  await addSale(client, 'unreadable', { ...noPrice, price_amount: 0.001, area_m2: 0.001, built_area_m2: 0.001, district: 'Lima 999' });
  await addSale(client, 'only-address', { ...noPrice, address: 'Calle Inventada 123' });
  await addSale(client, 'maintenance-not-included', { ...noPrice, maintenance_included: 0 });
  await addSale(client, 'built-area', { ...noPrice, built_area_m2: 75 });
  await addSale(client, 'age-zero', { ...noPrice, age_years: 0 });
  await addSale(client, 'condition-new', { ...noPrice, sale_condition: 'new' });
  await addSale(client, 'maintenance-included', { ...noPrice, maintenance_included: 1 });
  await addSale(client, 'studio', { ...noPrice, bedrooms: 0 });

  assert.deepEqual(await codes(client), ['age-zero', 'built-area', 'condition-new', 'maintenance-included', 'studio']);
});

test('new sale columns enforce value checks while allowing null', async (t) => {
  const client = await permittedDatabase(t);
  await assert.rejects(addSale(client, 'zero-built', { built_area_m2: 0 }), /CHECK constraint failed/);
  await assert.rejects(addSale(client, 'neg-built', { built_area_m2: -10 }), /CHECK constraint failed/);
  await assert.rejects(addSale(client, 'neg-age', { age_years: -1 }), /CHECK constraint failed/);
  await assert.rejects(addSale(client, 'bad-cond', { sale_condition: 'used' }), /CHECK constraint failed/);
  await addSale(client, 'a-null', { built_area_m2: null, age_years: null, sale_condition: null });
  await addSale(client, 'b-new', { built_area_m2: 60, age_years: 0, sale_condition: 'new' });
  await addSale(client, 'c-resale', { built_area_m2: 120, age_years: 15, sale_condition: 'resale' });

  assert.deepEqual(
    (await readView(client)).map(({ code, built_area_m2, age_years, sale_condition }) => [
      code,
      built_area_m2,
      age_years,
      sale_condition,
    ]),
    [
      ['a-null', null, null, null],
      ['b-new', 60, 0, 'new'],
      ['c-resale', 120, 15, 'resale'],
    ],
  );
});

test('rental permission does not expose a sale home from a sale search', async (t) => {
  const client = await emptyDatabase(t);
  await permit(client, RENT_SEARCH);
  await addSale(client, 'sale-only');

  assert.deepEqual(await codes(client), []);
});

test('every active link needs a permission that covers today', async (t) => {
  const client = await permittedDatabase(t);
  const search = (name: string) => `https://${name}.example.test/venta`;
  await permit(client, search('not-started'), day(1), day(30));
  await permit(client, search('ended'), day(-30), day(-1));
  for (const name of ['missing', 'not-started', 'ended']) {
    await addHomeWithoutLinks(client, name);
    await addLink(client, name, search(name));
    await addSale(client, `shared-${name}`);
    await addLink(client, `shared-${name}`, search(name));
  }
  await addHomeWithoutLinks(client, 'no-search');
  await addLink(client, 'no-search', null);
  await addHomeWithoutLinks(client, 'no-links');
  await addSale(client, 'old-link');
  await addLink(client, 'old-link', search('missing'), { active: 0, delisted_at: ago(MINUTE_MS) });

  assert.deepEqual(await codes(client), ['old-link']);
});

test('a withdrawn permission hides its sale homes at once, and boundary UTC days count', async (t) => {
  const client = await emptyDatabase(t);
  await addSale(client, 'home');
  const today = day(0);

  await permit(client, SALE_SEARCH, today, today);
  assert.deepEqual(await codes(client), ['home']);

  await client.execute({ sql: 'UPDATE search_permissions SET starts_on = ?, ends_on = ?', args: [day(-30), day(-1)] });
  assert.deepEqual(await codes(client), []);

  await permit(client, SALE_SEARCH, day(-30), day(30));
  assert.deepEqual(await codes(client), ['home']);

  await client.execute('DELETE FROM search_permissions');
  assert.deepEqual(await codes(client), []);
});

test('a sale home stays visible past 7 days and leaves after 10 days', async (t) => {
  const client = await permittedDatabase(t);
  await addSale(client, 'eight-days', { last_seen_at: ago(8 * DAY_MS) });
  await addSale(client, 'almost-ten', { last_seen_at: ago(10 * DAY_MS - MINUTE_MS) });
  await addSale(client, 'past-ten', { last_seen_at: ago(10 * DAY_MS + MINUTE_MS) });

  assert.deepEqual(await codes(client), ['almost-ten', 'eight-days']);
});

test('contact details in url, district or address are nulled while the sale home stays', async (t) => {
  const client = await permittedDatabase(t);
  await addSale(client, 'a-phone-link', {}, { url: 'https://one.example.test/a?whatsapp=1' });
  await addSale(client, 'b-bad-district', { district: 'Lima 999' });
  await addSale(client, 'c-phone-address', { address: 'tel 987 654 321' });
  await addSale(client, 'd-clean', { district: 'Surco', address: 'Av. Inventada 123, 15039' });

  assert.deepEqual(
    (await readView(client)).map(({ code, url, district, address }) => [code, url !== null, district, address]),
    [
      ['a-phone-link', false, null, null],
      ['b-bad-district', true, null, null],
      ['c-phone-address', true, null, null],
      ['d-clean', true, 'Surco', 'Av. Inventada 123, 15039'],
    ],
  );
});

test('reading encaja_sales_v1 looks up the searches of a link by index', async (t) => {
  const client = await emptyDatabase(t);

  const { rows } = await client.execute('EXPLAIN QUERY PLAN SELECT * FROM encaja_sales_v1');

  const plan = rows.map(({ detail }) => String(detail));
  assert.ok(plan.some((step) => step.includes('home_source_searches_listing')), plan.join('\n'));
});
