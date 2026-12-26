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

async function addHomeWithoutLinks(client: Client, homeId: string, facts: Facts = {}) {
  const seen = ago(MINUTE_MS);
  await insert(client, 'homes', {
    home_id: homeId,
    operation: 'rent',
    property_type: 'apartment',
    price_amount: 2500,
    price_currency: 'PEN',
    rental_unit: 'whole_home',
    active: 1,
    first_seen_at: seen,
    last_seen_at: seen,
    ...facts,
  });
}

async function addHome(client: Client, homeId: string, facts: Facts = {}, link: Facts = {}) {
  await addHomeWithoutLinks(client, homeId, facts);
  await addLink(client, homeId, SEARCH, link);
}

async function readView(client: Client) {
  const { rows } = await client.execute('SELECT * FROM encaja_homes_v1 ORDER BY code');
  return rows.map((row) => ({ ...row }));
}

async function codes(client: Client) {
  return (await readView(client)).map(({ code }) => code);
}

test('a permitted whole home for monthly rent has one row with the documented columns', async (t) => {
  const client = await permittedDatabase(t);
  await permit(client, OTHER_SEARCH);
  const lastSeenAt = ago(MINUTE_MS);
  await addHomeWithoutLinks(client, 'full', {
    price_amount: 2500.456,
    maintenance_included: 0,
    maintenance_amount: 300,
    maintenance_currency: 'USD',
    area_m2: 70.456,
    bedrooms: 0,
    district: 'Jesús María',
    balcony: 1,
    parking: 0,
    furnished: 1,
    address: 'Av. Inventada 123, piso 4',
    last_seen_at: lastSeenAt,
  });
  await addLink(client, 'full', SEARCH, { first_seen_at: ago(DAY_MS) });
  await addLink(client, 'full', OTHER_SEARCH, { first_seen_at: ago(2 * DAY_MS) });

  assert.deepEqual(await readView(client), [
    {
      code: 'full',
      url: 'https://two.example.test/full',
      rent_amount: 2500.46,
      rent_currency: 'PEN',
      maintenance_included: 0,
      maintenance_amount: 300,
      maintenance_currency: 'USD',
      bills_included: null,
      bills_covered: null,
      bills_covered_by: null,
      area_m2: 70.46,
      bedrooms: 0,
      district: 'Jesús María',
      balcony: 1,
      parking: 0,
      pets_allowed: null,
      furnished: 1,
      last_seen_at: lastSeenAt,
      address: 'Av. Inventada 123, piso 4',
      fridge: null,
      washing_machine: null,
    },
  ]);
});

test('rooms, unknown units, sales, temporary rentals and delisted homes are left out', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'home');
  await addHome(client, 'private-room', { rental_unit: 'private_room' });
  await addHome(client, 'shared-room', { rental_unit: 'shared_room' });
  await addHome(client, 'unknown', { rental_unit: 'unknown' });
  await addHome(client, 'office', { rental_unit: 'unknown', property_type: 'office' });
  await addHome(client, 'shop', { rental_unit: 'unknown', property_type: 'commercial' });
  await addHome(client, 'sale', { operation: 'sale' });
  await addHome(client, 'temporary', { operation: 'vacation_rental' });
  await addHome(client, 'other', { operation: 'other' });
  await addHome(client, 'delisted', { active: 0, delisted_at: ago(MINUTE_MS) });

  assert.deepEqual(await codes(client), ['home']);
});

test('a home with no fact encaja can read is left out', async (t) => {
  const client = await permittedDatabase(t);
  const noPrice = { price_amount: null, price_currency: null };
  await addHome(client, 'no-facts', noPrice);
  await addHome(client, 'unreadable', { ...noPrice, price_amount: 0.001, area_m2: 0.001, district: 'Lima 999' });
  await addHome(client, 'unreadable-maintenance', { ...noPrice, maintenance_included: 0, maintenance_amount: 0.001 });
  await addHome(client, 'only-bills', { ...noPrice, bills_included: 'all', bills_covered_by: 'rent' });
  await addHome(client, 'maintenance-included', { ...noPrice, maintenance_included: 1 });
  await addHome(client, 'not-furnished', { ...noPrice, furnished: 0 });
  await addHome(client, 'studio', { ...noPrice, bedrooms: 0 });

  assert.deepEqual(await codes(client), ['maintenance-included', 'not-furnished', 'studio']);
});

test('the view says which utilities are covered and by what, and null when the advert does not say', async (t) => {
  const client = await permittedDatabase(t);
  const bills: Record<string, Facts> = {
    'a-all': { bills_included: 'all', bills_covered: 'electricity,gas,internet,water', bills_covered_by: 'rent' },
    'b-some': { bills_included: 'some', bills_covered: 'water', bills_covered_by: 'maintenance' },
    'c-separate': { bills_included: 'none', bills_covered: null, bills_covered_by: null },
    'd-not-stated': { bills_included: null, bills_covered: null, bills_covered_by: null },
  };
  for (const [homeId, facts] of Object.entries(bills)) await addHome(client, homeId, facts);

  const shown = (await readView(client)).map(({ bills_included, bills_covered, bills_covered_by }) => ({
    bills_included,
    bills_covered,
    bills_covered_by,
  }));

  assert.deepEqual(shown, Object.values(bills));
  await assert.rejects(addHome(client, 'wrong', { bills_covered_by: 'deposit' }), /CHECK constraint failed/);
});

test('every active link needs a permission that covers today', async (t) => {
  const client = await permittedDatabase(t);
  const search = (name: string) => `https://${name}.example.test/search`;
  await permit(client, search('not-started'), day(1), day(30));
  await permit(client, search('ended'), day(-30), day(-1));
  for (const name of ['missing', 'not-started', 'ended']) {
    await addHomeWithoutLinks(client, name);
    await addLink(client, name, search(name));
    await addHome(client, `shared-${name}`);
    await addLink(client, `shared-${name}`, search(name));
  }
  await addHomeWithoutLinks(client, 'no-search');
  await addLink(client, 'no-search', null);
  await addHomeWithoutLinks(client, 'no-links');
  await addHome(client, 'old-link');
  await addLink(client, 'old-link', search('missing'), { active: 0, delisted_at: ago(MINUTE_MS) });

  assert.deepEqual(await codes(client), ['old-link']);
});

test('a link found by two searches needs only one of them permitted', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'home');
  await insert(client, 'home_source_searches', {
    domain: 'one.example.test',
    listing_id: 'home',
    search: 'https://one.example.test/refused',
  });

  assert.deepEqual(await codes(client), ['home']);
});

test('a permission counts on its first and last day, in UTC, and not the day after', async (t) => {
  const client = await emptyDatabase(t);
  await addHome(client, 'home');
  const today = day(0);

  await permit(client, SEARCH, today, today);
  assert.deepEqual(await codes(client), ['home']);

  await client.execute({ sql: 'UPDATE search_permissions SET starts_on = ?, ends_on = ?', args: [day(-30), day(-1)] });
  assert.deepEqual(await codes(client), []);
});

test('a permission date that is not a real day is refused', async (t) => {
  const client = await emptyDatabase(t);

  for (const date of ['unknown', '2026-02-30', '2026-1-5', '2026-01-05T00:00:00.000Z']) {
    await assert.rejects(permit(client, SEARCH, date, day(30)), /CHECK constraint failed/);
    await assert.rejects(permit(client, SEARCH, day(-30), date), /CHECK constraint failed/);
  }
});

test('a withdrawn permission hides its homes at once', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'home');
  assert.deepEqual(await codes(client), ['home']);

  await client.execute('DELETE FROM search_permissions');

  assert.deepEqual(await codes(client), []);
});

test('a home leaves 7 days after it was last seen', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'recent', { last_seen_at: ago(7 * DAY_MS - MINUTE_MS) });
  await addHome(client, 'gone', { last_seen_at: ago(7 * DAY_MS + MINUTE_MS) });

  assert.deepEqual(await codes(client), ['recent']);
});

test('homes of a search that is never complete are there', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'home');
  await insert(client, 'collections', {
    search: SEARCH,
    started_at: ago(DAY_MS),
    pages: 10,
    state: 'incomplete',
    reason: 'the run stops at page 10, so the search may have more',
  });
  await insert(client, 'collections', { search: SEARCH, started_at: ago(MINUTE_MS), pages: 10, state: 'open' });

  assert.deepEqual(await codes(client), ['home']);
});

test('a link with contact details is empty and its home stays', async (t) => {
  const client = await permittedDatabase(t);
  const links = [
    'https://one.example.test/a?phone=1',
    'https://one.example.test/a?x=1&telefono=1',
    'https://one.example.test/a?CELULAR=1',
    'https://one.example.test/a?whatsapp_number=1',
    'https://one.example.test/a?mail=someone@example.test',
    'https://one.example.test/a?mail=someone%40example.test',
    'https://wa.me/1',
    'https://WA.me',
    'https://wa.link/abc',
    'https://api.whatsapp.com/send',
    'https://whatsapp.com:443/send',
    'https://t.me?x=1',
    'https://maps.goo.gl#x',
    'https://one.example.test/a?next=https://t.me/someone',
    `https://one.example.test/${'a'.repeat(2048)}`,
  ];
  for (const [index, url] of links.entries()) await addHome(client, `home-${index}`, {}, { url });

  const rows = await readView(client);

  assert.equal(rows.length, links.length);
  assert.deepEqual(rows.filter(({ url }) => url !== null), []);
});

test('an ordinary link is kept as it is', async (t) => {
  const client = await permittedDatabase(t);
  const links = [
    'https://one.example.test/a,b',
    'https://one.example.test/Hotel-Celeste?page=2&hotel=1',
    'https://one.example.test/phone=1',
    'https://chat.me/a',
    'https://wa.me.example.test/a',
    `https://one.example.test/${'a'.repeat(2023)}`,
  ];
  for (const [index, url] of links.entries()) await addHome(client, `home-${index}`, {}, { url });

  assert.deepEqual((await readView(client)).map(({ url }) => url), links);
});

test('a district that may hold a contact or is misencoded is empty', async (t) => {
  const client = await permittedDatabase(t);
  const districts = ['Lima 999', 'a@b', 'Jes\uFFFDs Mar\u00eda', 'a'.repeat(61), 'a'.repeat(60)];
  for (const [index, district] of districts.entries()) await addHome(client, `home-${index}`, { district });

  assert.deepEqual((await readView(client)).map(({ district }) => district), [null, null, null, null, 'a'.repeat(60)]);
});

test('fridge and washing_machine are the last columns, hold 1, 0 or null, and are not facts by themselves', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'a-stated', { fridge: 1, washing_machine: 0 });
  await addHome(client, 'b-unstated');
  await addHome(client, 'c-fridge-only', { price_amount: null, price_currency: null, fridge: 1 });
  await addHome(client, 'd-washer-only', { price_amount: null, price_currency: null, washing_machine: 0 });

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

test('the address is null when the home has none, and not a fact by itself', async (t) => {
  const client = await permittedDatabase(t);
  await addHome(client, 'a-with', { address: 'Calle Imaginaria 456' });
  await addHome(client, 'b-without');
  await addHome(client, 'c-address-only', { price_amount: null, price_currency: null, address: 'Calle Imaginaria 789' });

  const rows = await readView(client);

  assert.deepEqual(rows.map(({ code, address }) => [code, address]), [
    ['a-with', 'Calle Imaginaria 456'],
    ['b-without', null],
  ]);
});

test('a stored address that may hold a phone number is empty and its home stays', async (t) => {
  const client = await permittedDatabase(t);
  const addresses = ['tel 987_654_321', 'tel 987\u2013654\u2013321', 'tel +51*987*654*321', 'tel 987 654 321', 'Av. Inventada 1234, 15074'];
  for (const [index, address] of addresses.entries()) await addHome(client, `home-${index}`, { address });

  assert.deepEqual((await readView(client)).map(({ address }) => address), [null, null, null, null, 'Av. Inventada 1234, 15074']);
});

test('without permission dates the view has no rows', async (t) => {
  const client = await emptyDatabase(t);
  assert.deepEqual(await readView(client), []);

  await addHome(client, 'home');

  assert.deepEqual(await readView(client), []);
});

test('reading the view looks up the searches of a link by index', async (t) => {
  const client = await emptyDatabase(t);

  const { rows } = await client.execute('EXPLAIN QUERY PLAN SELECT * FROM encaja_homes_v1');

  const plan = rows.map(({ detail }) => String(detail));
  assert.ok(plan.some((step) => step.includes('home_source_searches_listing')), plan.join('\n'));
});
