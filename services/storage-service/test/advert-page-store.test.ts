import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { cardHashesOf, TursoAdvertPageStore } from '../src/turso/advert-page-store';
import { createTursoClient } from '../src/turso/client';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import type { RealEstateListing } from '../src/types/real-estate.types';

const DOMAIN = 'roomver.com';
const DAY1 = new Date('2026-06-01T10:00:00.000Z');
const DAY2 = new Date('2026-06-02T10:00:00.000Z');

const listing = (overrides: Partial<RealEstateListing> = {}): RealEstateListing => ({
  listingId: 'adv-1',
  domain: DOMAIN,
  url: 'https://www.roomver.com/aquilerhabitaciones/adv-1',
  operation: 'rent',
  propertyType: 'apartment',
  price: { amount: 1500, currency: 'PEN', usdAmount: 400 },
  maintenance: null,
  areaM2: 40,
  builtAreaM2: null,
  ageYears: null,
  saleCondition: null,
  bedrooms: 1,
  bathrooms: 1,
  district: 'Valle Inventado',
  balcony: null,
  parking: null,
  petsAllowed: null,
  furnished: null,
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
  address: null,
  addressKey: null,
  ...overrides,
});

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return { client, store: new TursoAdvertPageStore(client), homes: new TursoHomeStore(client) };
}

test('new card is due, unchanged card is not, changed price is due again, and parser bump keeps it quiet', async (t) => {
  const { client, store } = await setUp(t);
  const first = listing();
  const photos = [{ listing: [DOMAIN, 'adv-1', 'rent'] as [string, string, 'rent'], photos: [{ key: 'p1', url: 'https://www.roomver.com/p1.jpg' }] }];

  await store.recordCards(cardHashesOf([first], photos, 1), DAY1);
  const row1 = (await client.execute('SELECT card_hash, card_version, due_at, tries FROM advert_pages')).rows[0];
  assert.equal(row1.due_at, DAY1.toISOString());
  assert.equal(Number(row1.card_version), 1);

  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: DAY1.toISOString(),
    readAt: DAY1.toISOString(),
    problem: null,
    photos: 4,
    retryAt: null,
    maxTries: 3,
  });

  await store.recordCards(cardHashesOf([first], photos, 1), DAY2);
  const unchanged = (await client.execute('SELECT due_at FROM advert_pages')).rows[0];
  assert.equal(unchanged.due_at, null);

  await store.recordCards(cardHashesOf([listing({ price: { amount: 1600, currency: 'PEN', usdAmount: 420 } })], photos, 2), DAY2);
  const bumped = (await client.execute('SELECT card_hash, card_version, due_at FROM advert_pages')).rows[0];
  assert.equal(Number(bumped.card_version), 2);
  assert.equal(bumped.due_at, null);
  assert.notEqual(bumped.card_hash, row1.card_hash);

  await store.recordCards(cardHashesOf([listing({ price: { amount: 1700, currency: 'PEN', usdAmount: 440 } })], photos, 2), DAY2);
  const changed = (await client.execute('SELECT due_at, tries FROM advert_pages')).rows[0];
  assert.equal(changed.due_at, DAY2.toISOString());
  assert.equal(Number(changed.tries), 0);
});

test('two offers of one advert produce one card hash row and one nextDue request', async (t) => {
  const { store, homes } = await setUp(t);
  const rent = listing({ operation: 'rent' });
  const sale = listing({ operation: 'sale', price: { amount: 300_000, currency: 'PEN', usdAmount: 80_000 } });
  await homes.saveListings([rent, sale], DAY1);

  const cards = cardHashesOf([rent, sale], [], 1);
  assert.equal(cards.length, 1);

  await store.recordCards(cards, DAY1);
  const due = await store.nextDue(DOMAIN, DAY1.toISOString());
  assert.deepEqual(due, { advertId: 'adv-1', url: rent.url });
});

test('request counts reset on a new UTC day, unanswered pages wait until next day, and failures stop after maxTries', async (t) => {
  const { store, homes } = await setUp(t);
  await homes.saveListings([listing()], DAY1);
  await store.ensureSite(DOMAIN, '2026-06-01');
  await store.recordCards(cardHashesOf([listing()], [], 1), DAY1);

  await store.recordRequest(DOMAIN, 'adv-1', DAY1.toISOString(), '2026-06-01');
  assert.equal(await store.hasUnanswered(DOMAIN), true);
  assert.equal((await store.site(DOMAIN))?.opened, 1);
  assert.equal((await store.site(DOMAIN))?.openedInBatch, 1);

  const marked = await store.markUnanswered(
    DOMAIN,
    '2026-06-01T11:00:00.000Z',
    '2026-06-01T11:05:00.000Z',
    '2026-06-02T00:00:00.000Z',
    '2026-06-02T11:05:00.000Z',
    3
  );
  assert.equal(marked, 1);
  assert.equal(await store.hasUnanswered(DOMAIN), false);
  assert.equal((await store.site(DOMAIN))?.waitUntil, '2026-06-02T00:00:00.000Z');

  await store.recordRequest(DOMAIN, 'adv-1', DAY2.toISOString(), '2026-06-02');
  assert.equal((await store.site(DOMAIN))?.opened, 1);
  assert.equal((await store.site(DOMAIN))?.openedInBatch, 2);

  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: DAY2.toISOString(),
    problem: 'failed',
    photos: null,
    retryAt: '2026-06-03T10:00:00.000Z',
    maxTries: 3,
  });
  assert.equal(await store.nextDue(DOMAIN, '2026-06-03T11:00:00.000Z') !== null, true);

  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: '2026-06-03T11:00:00.000Z',
    problem: 'failed',
    photos: null,
    retryAt: '2026-06-04T10:00:00.000Z',
    maxTries: 3,
  });
  assert.equal(await store.nextDue(DOMAIN, '2026-06-05T00:00:00.000Z'), null);

  await store.stopSite(DOMAIN, 'http_403', '2026-06-03');
  assert.equal((await store.site(DOMAIN))?.state, 'stopped');
  assert.equal((await store.site(DOMAIN))?.reason, 'http_403');
  assert.equal(await store.purgeSite(DOMAIN), 1);
});

test('gone never retries and an older read does not overwrite a newer reading', async (t) => {
  const { client, store } = await setUp(t);
  await store.recordCards(cardHashesOf([listing()], [], 1), DAY1);

  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: DAY2.toISOString(),
    readAt: DAY2.toISOString(),
    problem: null,
    photos: 6,
    retryAt: null,
    maxTries: 3,
  });
  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: DAY1.toISOString(),
    readAt: DAY1.toISOString(),
    problem: null,
    photos: 2,
    retryAt: null,
    maxTries: 3,
  });

  const kept = (await client.execute('SELECT photos, read_at FROM advert_pages')).rows[0];
  assert.equal(Number(kept.photos), 6);
  assert.equal(kept.read_at, DAY2.toISOString());

  await store.recordAnswer(DOMAIN, 'adv-1', {
    answeredAt: '2026-06-03T10:00:00.000Z',
    problem: 'gone',
    photos: null,
    retryAt: '2026-06-04T10:00:00.000Z',
    maxTries: 3,
  });
  const gone = (await client.execute('SELECT due_at, problem FROM advert_pages')).rows[0];
  assert.equal(gone.due_at, null);
  assert.equal(gone.problem, 'gone');
});
