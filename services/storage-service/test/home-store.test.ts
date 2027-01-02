import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client } from '@libsql/client';
import { keyOfListing } from '../src/services/listing-normalizer';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPhotoStore } from '../src/turso/photo-store';
import type { ListingKey, RealEstateListing } from '../src/types/real-estate.types';

const at = (day: number) => new Date(Date.UTC(2026, 0, day));
const seen = (day: number) => at(day).toISOString();
const asking = (amount: number): Pick<RealEstateListing, 'price'> => ({
  price: { amount, currency: 'PEN', usdAmount: null },
});
const bare = (facts: Partial<RealEstateListing> = {}): RealEstateListing => ({
  listingId: '900000001',
  domain: 'one.example.test',
  url: 'https://one.example.test/900000001',
  operation: 'other',
  propertyType: 'other',
  price: null,
  maintenance: null,
  areaM2: null,
  bedrooms: null,
  bathrooms: null,
  district: null,
  balcony: null,
  parking: null,
  petsAllowed: null,
  furnished: null,
  fridge: null,
  washingMachine: null,
  publishedAt: null,
  rentalUnit: 'unknown',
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
  address: null,
  addressKey: null,
  builtAreaM2: null,
  ageYears: null,
  saleCondition: null,
  ...facts,
});
const flat = (facts: Partial<RealEstateListing> = {}) =>
  bare({
    operation: 'rent',
    propertyType: 'apartment',
    ...asking(1500),
    areaM2: 60.5,
    bedrooms: 2,
    bathrooms: 1,
    district: 'Distrito Inventado',
    rentalUnit: 'whole_home',
    addressKey: 'key-of-unit-502',
    ...facts,
  });
const elsewhere = (facts: Partial<RealEstateListing> = {}) =>
  flat({ listingId: '800000001', domain: 'two.example.test', url: 'https://two.example.test/800000001', ...facts });
const room = (facts: Partial<RealEstateListing> = {}) =>
  bare({
    operation: 'rent',
    propertyType: 'apartment',
    ...asking(700),
    areaM2: 12,
    district: 'Distrito Inventado',
    rentalUnit: 'private_room',
    roommateOption: true,
    rentalEvidence: { source: 'category', value: 'habitaciones' },
    ...facts,
  });

async function emptyStore(t: TestContext): Promise<{ client: Client; store: TursoHomeStore }> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  let homes = 0;
  return { client, store: new TursoHomeStore(client, () => `home-${++homes}`) };
}

async function rowsOf(client: Client, sql: string) {
  const { rows } = await client.execute(sql);
  return rows.map((row) => ({ ...row }));
}

const homeRows = (client: Client) => rowsOf(client, 'SELECT * FROM homes ORDER BY home_id');
const linkRows = (client: Client) => rowsOf(client, 'SELECT * FROM home_sources ORDER BY domain, listing_id');
const priceRows = (client: Client) => rowsOf(client, 'SELECT * FROM home_prices ORDER BY home_id, observed_at');
const allRows = async (client: Client) => [await homeRows(client), await linkRows(client), await priceRows(client)];
const linksOfHomes = async (client: Client) =>
  (await linkRows(client)).map(({ home_id, listing_id }) => [home_id, listing_id]);
const states = async (client: Client) => ({
  home: (await homeRows(client)).map(({ active, delisted_at }) => [active, delisted_at !== null]),
  links: (await linkRows(client)).map(({ active, delisted_at }) => [active, delisted_at !== null]),
});

async function delistUnseenSince(t: TestContext, client: Client, day: number) {
  t.mock.method(console, 'log', () => {});
  const collections = new TursoCollectionStore(client, {
    abandonedAfterMs: 24 * 60 * 60 * 1000,
    minFailedInARow: 2,
    confirmedNextLinkHosts: ['urbania.pe'],
  });
  const offers = await rowsOf(client, 'SELECT domain, advert_id, operation FROM home_sources JOIN homes USING (home_id)');
  const listings = offers.map((offer) => Object.values(offer) as ListingKey);
  const pages = [listings, [['one.example.test', 'on the last page', 'rent'] as ListingKey], []];
  const readings = [0, 1, 2].flatMap((minute) => {
    const startedAt = new Date(at(day).getTime() + minute * 60_000);
    return pages.map((seen, index) => ({
      startedAt,
      page: { search: 'https://one.example.test/search', startedAt: startedAt.toISOString(), page: index + 1, pages: pages.length },
      reading: { problem: null, listings: seen, unread: [], hasNextPage: index === 0 },
    }));
  });
  for (const { page, reading, startedAt } of readings) {
    await collections.recordPage(page, reading, startedAt, { hasNextPages: false, isRefused: false });
  }
}

test('missing facts are stored as NULL', async (t) => {
  const { client, store } = await emptyStore(t);

  assert.equal(await store.saveListings([bare({ areaM2: 60.5 })], at(1)), 1);

  const [row] = await homeRows(client);
  const stated = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
  assert.deepEqual(stated, {
    home_id: 'home-1',
    operation: 'other',
    property_type: 'other',
    area_m2: 60.5,
    rental_unit: 'unknown',
    active: 1,
    first_seen_at: seen(1),
    last_seen_at: seen(1),
    code: 'home-1',
  });
  assert.deepEqual(await priceRows(client), []);
});

test('maintenance included, an amount and nothing are told apart', async (t) => {
  const { client, store } = await emptyStore(t);
  const page = (['included', { amount: 250, currency: 'PEN' }, null] as const).map((maintenance, index) =>
    flat({ listingId: `90000000${index}`, addressKey: null, maintenance }),
  );

  await store.saveListings(page, at(1));

  assert.deepEqual(
    (await homeRows(client)).map((row) => [row.maintenance_included, row.maintenance_amount, row.maintenance_currency]),
    [
      [1, null, null],
      [0, 250, 'PEN'],
      [null, null, null],
    ],
  );
});

test('a room keeps every fact and is told apart by rental_unit', async (t) => {
  const { client, store } = await emptyStore(t);
  const facts = room({
    bathroomType: 'shared',
    maxOccupants: 1,
    currentHousemates: 0,
    tenantPreference: 'estudiantes',
    billsIncluded: 'some',
    billsCovered: ['electricity', 'water'],
    billsCoveredBy: 'rent',
    minimumStayMonths: 6,
    visitorsAllowed: false,
    smokingAllowed: true,
    sharedAreas: ['kitchen', 'laundry'],
  });

  await store.saveListings([facts, flat({ listingId: '900000002' })], at(1));

  const [row, ...others] = await rowsOf(client, "SELECT * FROM homes WHERE rental_unit <> 'whole_home'");
  assert.deepEqual(others, []);
  assert.deepEqual(
    [row.rental_unit, row.roommate_option, row.rental_evidence_source, row.rental_evidence, row.area_m2, row.bedrooms],
    ['private_room', 1, 'category', 'habitaciones', 12, null],
  );
  assert.deepEqual(
    [row.bathroom_type, row.max_occupants, row.current_housemates, row.tenant_preference, row.bills_included],
    ['shared', 1, 0, 'estudiantes', 'some'],
  );
  assert.deepEqual([row.bills_covered, row.bills_covered_by], ['electricity,water', 'rent']);
  assert.deepEqual(
    [row.minimum_stay_months, row.visitors_allowed, row.smoking_allowed, row.shared_areas],
    [6, 0, 1, '["kitchen","laundry"]'],
  );
});

test('a list page is saved when its card says that a stored listing with bedrooms is a room', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat({ rentalUnit: 'unknown', bedrooms: 3 })], at(1));
  const card = room({ cardOnly: true, areaM2: null, bathroomType: 'shared' });

  await store.saveListings([card, { ...card, listingId: '900000002', bathroomType: null }], at(2));

  assert.deepEqual(
    (await homeRows(client)).map((row) => [row.rental_unit, row.bedrooms, row.bathrooms, row.area_m2, row.bathroom_type]),
    [
      ['private_room', null, null, null, 'shared'],
      ['private_room', null, null, null, null],
    ],
  );
});

test('stored facts of a shared home are the same after another site is collected', async (t) => {
  const { client, store } = await emptyStore(t);
  const stated = flat({
    price: { amount: 3700, currency: 'PEN', usdAmount: 1000 },
    maintenance: { amount: 250, currency: 'USD' },
    balcony: true,
    parking: false,
    petsAllowed: false,
    furnished: true,
    fridge: true,
    washingMachine: false,
    publishedAt: '2026-01-01',
    roommateOption: false,
    rentalEvidence: { source: 'words', value: 'departamento completo' },
    bathroomType: 'private',
    maxOccupants: 4,
    currentHousemates: 0,
    tenantPreference: 'familias',
    billsIncluded: 'some',
    billsCovered: ['internet', 'water'],
    billsCoveredBy: 'maintenance',
    minimumStayMonths: 12,
    visitorsAllowed: true,
    smokingAllowed: false,
    sharedAreas: ['terrace'],
  });
  await store.saveListings([stated], at(1));
  const [before] = await homeRows(client);

  await store.saveListings([elsewhere()], at(2));

  assert.deepEqual(await homeRows(client), [{ ...before, last_seen_at: seen(2) }]);
});

test('rooms of one home and that home are separate, and a room collected again is one', async (t) => {
  const { client, store } = await emptyStore(t);
  const page = [room(), room({ listingId: '900000002' }), flat({ listingId: '900000003' })];

  await store.saveListings(page, at(1));
  await store.saveListings([room()], at(2));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-2', '900000002'],
    ['home-3', '900000003'],
  ]);
  assert.equal((await homeRows(client)).length, 3);
});

test('a link of a shared home that now offers a room gets its own record', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere()], at(2));

  await store.saveListings([elsewhere(room({ listingId: '800000001', domain: 'two.example.test' }))], at(3));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-2', '800000001'],
  ]);
  assert.deepEqual(
    (await homeRows(client)).map(({ rental_unit, bedrooms }) => [rental_unit, bedrooms]),
    [
      ['whole_home', 2],
      ['private_room', null],
    ],
  );
});

test('the same page twice and overlapping pages leave the same rows', async (t) => {
  const { client, store } = await emptyStore(t);
  const page = [flat(), room({ listingId: '900000002' })];
  await store.saveListings(page, at(1));
  const once = await allRows(client);

  assert.equal(await store.saveListings(page, at(1)), 0);
  assert.deepEqual(await allRows(client), once);

  await store.saveListings([page[1], room({ listingId: '900000003' })], at(2));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-2', '900000002'],
    ['home-3', '900000003'],
  ]);
  assert.equal((await priceRows(client)).length, 3);
});

test('a listing collected again updates its row and keeps its home_id', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));

  await store.saveListings([flat({ ...asking(1400), petsAllowed: true, bathrooms: null })], at(2));

  const [home, ...others] = await homeRows(client);
  assert.deepEqual(others, []);
  assert.deepEqual(
    [home.home_id, home.price_amount, home.pets_allowed, home.bathrooms, home.first_seen_at, home.last_seen_at],
    ['home-1', 1400, 1, null, seen(1), seen(2)],
  );
  assert.deepEqual((await priceRows(client)).map(({ amount }) => amount), [1500, 1400]);
});

test('the same home on two sites is one home with two links, and any doubt keeps two', async (t) => {
  const { client, store } = await emptyStore(t);

  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere(), elsewhere({ listingId: '800000002', addressKey: null })], at(2));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-1', '800000001'],
    ['home-2', '800000002'],
  ]);
});

test('the home and the history have the price of the lead, and each link has its own', async (t) => {
  const { client, store } = await emptyStore(t);
  const prices = async () => ({
    home: (await homeRows(client)).map(({ price_amount }) => price_amount),
    links: (await linkRows(client)).map(({ price_amount }) => price_amount),
    history: (await priceRows(client)).map(({ amount }) => amount),
  });
  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere(asking(1800))], at(2));
  assert.deepEqual(await prices(), { home: [1500], links: [1500, 1800], history: [1500] });

  await store.saveListings([elsewhere(asking(1400))], at(3));
  await store.saveListings([flat(asking(1400))], at(4));
  assert.deepEqual(await prices(), { home: [1400], links: [1400, 1400], history: [1500, 1400] });

  await store.saveListings([flat({ price: null })], at(5));
  assert.deepEqual((await prices()).history, [1500, 1400]);
});

test('a link that contradicts its shared home leaves, and the first home keeps its id', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere()], at(2));

  await store.saveListings([flat({ bedrooms: 3 })], at(3));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-2', '900000001'],
    ['home-1', '800000001'],
  ]);
});

test('a home is active until its last link is inactive, and again with its history when one returns', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere()], at(3));

  await delistUnseenSince(t, client, 2);
  assert.deepEqual(await states(client), { home: [[1, false]], links: [[0, true], [1, false]] });

  await delistUnseenSince(t, client, 4);
  assert.deepEqual(await states(client), { home: [[0, true]], links: [[0, true], [0, true]] });
  assert.deepEqual(await store.getStats(), { activeHomes: 0, delistedHomes: 1 });
  const prices = await priceRows(client);
  assert.equal(prices.length, 1);

  await store.saveListings([flat()], at(5));
  assert.deepEqual(await states(client), { home: [[1, false]], links: [[1, false], [0, true]] });
  assert.deepEqual(await store.getStats(), { activeHomes: 1, delistedHomes: 0 });
  assert.deepEqual((await linkRows(client)).map(({ first_seen_at }) => first_seen_at), [seen(1), seen(3)]);
  assert.deepEqual(await priceRows(client), prices);
});

test('a listing that returns with a new id joins its delisted home', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  await delistUnseenSince(t, client, 2);

  await store.saveListings([flat({ listingId: '900000002' })], at(3));

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-1', '900000002'],
  ]);
  assert.deepEqual((await states(client)).home, [[1, false]]);
});

test('an older page stored after a newer one changes nothing', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(2));
  const newest = await allRows(client);

  assert.equal(await store.saveListings([flat(asking(1400))], at(1)), 0);

  assert.deepEqual(await allRows(client), newest);
});

test('when one write of a page fails, nothing from the page is stored', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  const before = await allRows(client);
  const refused = room({ listingId: '900000003', bedrooms: 2 });

  await assert.rejects(
    store.saveListings([flat(asking(1400)), room({ listingId: '900000002' }), refused], at(2)),
    /CHECK constraint failed/,
  );

  assert.deepEqual(await allRows(client), before);
  assert.equal(await store.saveListings([flat(asking(1400))], at(2)), 1);
});

test('saves started together run one at a time', async (t) => {
  const { client, store } = await emptyStore(t);

  await Promise.all([
    store.saveListings([flat()], at(1)),
    store.saveListings([elsewhere()], at(2)),
  ]);

  assert.deepEqual(await states(client), { home: [[1, false]], links: [[1, false], [1, false]] });
});

test('a new home gets an id of 24 lowercase letters', async (t) => {
  const { client } = await emptyStore(t);

  await new TursoHomeStore(client).saveListings([flat()], at(1));

  const [{ home_id }] = await homeRows(client);
  assert.match(String(home_id), /^[a-z]{24}$/);
});

test('correctListings updates facts and newest price in place without touching sighting, home id or address key', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat({ bedrooms: 1, addressKey: 'original-key', ...asking(1500) })], at(1));
  await delistUnseenSince(t, client, 2);
  const [before] = await homeRows(client);

  await store.correctListings(
    [flat({ bedrooms: 3, addressKey: 'new-key', url: 'https://one.example.test/fixed', ...asking(1700) })],
    at(1),
  );

  const [home] = await homeRows(client);
  const [link] = await linkRows(client);
  assert.deepEqual(
    [home.home_id, home.bedrooms, home.price_amount, home.address_key, home.active, home.last_seen_at],
    ['home-1', 3, 1700, 'original-key', 0, seen(1)],
  );
  assert.equal(home.delisted_at, before.delisted_at);
  assert.deepEqual(
    [link.home_id, link.url, link.price_amount, link.active, link.last_seen_at],
    ['home-1', 'https://one.example.test/fixed', 1700, 0, seen(1)],
  );
  assert.deepEqual(await priceRows(client), [
    { home_id: 'home-1', observed_at: seen(1), amount: 1700, currency: 'PEN', usd_amount: null },
  ]);
});

test('correctListings skips newer sightings, removes hallucinated prices, and adds missed listings without merging', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat({ bedrooms: 2, ...asking(1500) })], at(2));
  const newer = await allRows(client);

  assert.equal(await store.correctListings([flat({ bedrooms: 5, ...asking(999) })], at(1)), 0);
  assert.deepEqual(await allRows(client), newer);

  await store.correctListings([flat({ bedrooms: 2, price: null }), elsewhere()], at(2));

  assert.deepEqual(
    (await homeRows(client)).map(({ home_id, price_amount, first_seen_at, last_seen_at }) => [
      home_id,
      price_amount,
      first_seen_at,
      last_seen_at,
    ]),
    [
      ['home-1', null, seen(2), seen(2)],
      ['home-2', 1500, seen(2), seen(2)],
    ],
  );
  assert.deepEqual(await priceRows(client), [
    { home_id: 'home-2', observed_at: seen(2), amount: 1500, currency: 'PEN', usd_amount: null },
  ]);
});

test('stores the readable address for whole homes and rooms, keeps it on silence, and fills it on reprocess without changing address_key', async (t) => {
  const { client, store } = await emptyStore(t);

  await store.saveListings(
    [
      flat({ address: 'Av. Ejemplo 123, piso 4', addressKey: 'orig-key' }),
      room({ listingId: '700000001', domain: 'rooms.example.test', address: 'Jr. Cuarto 55' }),
    ],
    at(1),
  );
  await store.saveListings([flat({ address: null, addressKey: 'orig-key' })], at(2));

  const initial = await homeRows(client);
  assert.deepEqual(
    initial.map(({ address, address_key }) => [address, address_key]),
    [
      ['Av. Ejemplo 123, piso 4', 'orig-key'],
      ['Jr. Cuarto 55', null],
    ],
  );

  await store.saveListings([flat({ listingId: '900000002', address: null, addressKey: 'other-key' })], at(3));
  await store.correctListings(
    [flat({ listingId: '900000002', address: 'Ca. Relleno 9', addressKey: 'new-key' })],
    at(3),
  );

  const after = await homeRows(client);
  const reprocessed = after.find(({ home_id }) => home_id === 'home-3');
  assert.deepEqual([reprocessed?.address, reprocessed?.address_key], ['Ca. Relleno 9', 'other-key']);
});

const forSale = (facts: Partial<RealEstateListing> = {}) => flat({ operation: 'sale', ...asking(400_000), ...facts });
const offerRows = (client: Client) =>
  rowsOf(
    client,
    `SELECT homes.home_id, operation, advert_id, home_sources.price_amount, homes.last_seen_at
      FROM homes JOIN home_sources USING (home_id) ORDER BY homes.home_id`,
  );

test('an advert found for rent and for sale is two offers, each with its own price and history', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  const rental = await allRows(client);

  await store.saveListings([forSale()], at(2));

  const [homes, links, prices] = await allRows(client);
  assert.deepEqual([[homes[0]], [links[0]], [prices[0]]], rental);
  await store.saveListings([forSale(asking(390_000))], at(3));
  await store.saveListings([flat(asking(1600))], at(4));

  assert.deepEqual(await offerRows(client), [
    { home_id: 'home-1', operation: 'rent', advert_id: '900000001', price_amount: 1600, last_seen_at: seen(4) },
    { home_id: 'home-2', operation: 'sale', advert_id: '900000001', price_amount: 390_000, last_seen_at: seen(3) },
  ]);
  assert.deepEqual(
    (await priceRows(client)).map(({ home_id, amount }) => [home_id, amount]),
    [['home-1', 1500], ['home-1', 1600], ['home-2', 400_000], ['home-2', 390_000]],
  );
});

test('both offers of an advert can come on one page, whichever is first', async (t) => {
  for (const page of [[flat(), forSale()], [forSale(), flat()]]) {
    const { client, store } = await emptyStore(t);

    await store.saveListings(page, at(1));
    await store.saveListings(page, at(2));

    assert.deepEqual(
      (await offerRows(client)).map(({ operation, advert_id, price_amount }) => [operation, advert_id, price_amount]),
      page.map(({ operation, listingId, price }) => [operation, listingId, price?.amount]),
    );
  }
});

test('an advert whose operation is unclear leaves its rental as it was', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  const [rental] = await homeRows(client);

  await store.saveListings([flat({ operation: 'other', ...asking(400_000) })], at(2));

  assert.deepEqual((await homeRows(client))[0], rental);
  assert.deepEqual((await offerRows(client)).map(({ operation }) => operation), ['rent', 'other']);
});

test('a rental and a sale of the same home on two sites are two homes', async (t) => {
  const { client, store } = await emptyStore(t);

  await store.saveListings([flat()], at(1));
  await store.saveListings([elsewhere({ operation: 'sale' })], at(2));

  assert.deepEqual(await linksOfHomes(client), [['home-1', '900000001'], ['home-2', '800000001']]);
});

test('correcting a page changes only the offer of its own operation', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat(), forSale()], at(1));
  const [rental] = await homeRows(client);

  await store.correctListings([forSale({ bedrooms: 4, ...asking(410_000) })], at(1));

  const [unchanged, sale] = await homeRows(client);
  assert.deepEqual(unchanged, rental);
  assert.deepEqual([sale.bedrooms, sale.price_amount], [4, 410_000]);
  assert.deepEqual((await priceRows(client)).map(({ amount }) => amount), [1500, 410_000]);
});

test('a correction that changes the operation adds that offer and leaves the earlier one', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveListings([flat()], at(1));
  const rental = await allRows(client);

  await store.correctListings([forSale()], at(1));

  const [homes, links, prices] = await allRows(client);
  assert.deepEqual([[homes[0]], [links[0]], [prices[0]]], rental);
  assert.deepEqual(links.map(({ listing_id }) => listing_id), ['900000001', 'sale:900000001']);
  assert.deepEqual(
    (await offerRows(client)).map(({ operation, price_amount }) => [operation, price_amount]),
    [['rent', 1500], ['sale', 400_000]],
  );
});

test('an offer stored after a photo takedown of its advert does not show the photo from another site', async (t) => {
  const { client, store } = await emptyStore(t);
  const photos = new TursoPhotoStore(client);
  const now = new Date();
  const later = new Date(now.getTime() + 1);
  const today = now.toISOString().slice(0, 10);
  const search = 'https://two.example.test/rentals';
  const photo = { key: 'one', url: 'https://photos.example.com/one.jpg' };
  const copy = elsewhere();
  await store.saveListings([forSale()], now);
  await photos.save([{ listing: keyOfListing(forSale()), photos: [photo] }], now, () => true);
  await photos.takeDownPhoto('home-1', photo.url, now);

  await store.saveListings([flat(), copy], later);
  await photos.save([{ listing: keyOfListing(copy), photos: [photo] }], later, () => true);
  await client.batch([
    { sql: 'INSERT INTO home_source_searches SELECT domain, listing_id, ? FROM home_sources', args: [search] },
    { sql: "INSERT INTO search_permissions VALUES (?, ?, '9999-12-31')", args: [search, today] },
    { sql: "INSERT INTO photo_permissions VALUES (?, ?, '9999-12-31')", args: [search, today] },
  ]);

  assert.deepEqual(await linksOfHomes(client), [
    ['home-1', '900000001'],
    ['home-2', 'rent:900000001'],
    ['home-2', '800000001'],
  ]);
  assert.deepEqual((await photos.photosOfHome('home-2'))?.shown, []);
  await client.execute('DELETE FROM photo_takedowns');
  assert.equal((await photos.photosOfHome('home-2'))?.shown.length, 1);
});

test('stores and corrects built area, age, and sale condition through to encaja_sales_v1', async (t) => {
  const { client, store } = await emptyStore(t);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const search = 'https://one.example.test/sales';

  await store.saveListings([forSale({ areaM2: 120, builtAreaM2: 95, ageYears: 0, saleCondition: 'new' })], now);
  await client.batch([
    { sql: 'INSERT INTO home_source_searches SELECT domain, listing_id, ? FROM home_sources', args: [search] },
    { sql: "INSERT INTO search_permissions VALUES (?, ?, '9999-12-31')", args: [search, today] },
  ]);

  const before = (await client.execute('SELECT area_m2, built_area_m2, age_years, sale_condition FROM encaja_sales_v1')).rows;
  assert.deepEqual(before.map(({ area_m2, built_area_m2, age_years, sale_condition }) => [area_m2, built_area_m2, age_years, sale_condition]), [
    [120, 95, 0, 'new'],
  ]);

  await store.correctListings([forSale({ areaM2: 120, builtAreaM2: 98, ageYears: 5, saleCondition: 'resale' })], now);
  const after = (await client.execute('SELECT area_m2, built_area_m2, age_years, sale_condition FROM encaja_sales_v1')).rows;
  assert.deepEqual(after.map(({ area_m2, built_area_m2, age_years, sale_condition }) => [area_m2, built_area_m2, age_years, sale_condition]), [
    [120, 98, 5, 'resale'],
  ]);
});
