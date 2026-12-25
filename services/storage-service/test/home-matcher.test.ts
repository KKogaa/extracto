import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contradicts, findHome, isSameHome, type HomeFacts, type KnownHome } from '../src/services/home-matcher';

const facts = (changes: Partial<HomeFacts> = {}): HomeFacts => ({
  addressKey: 'key-of-unit-502',
  areaM2: 60.5,
  bedrooms: 2,
  operation: 'rent',
  propertyType: 'apartment',
  bathrooms: 1,
  balcony: true,
  parking: false,
  rentalUnit: 'whole_home',
  roommateOption: null,
  ...changes,
});
const listing = (changes: Partial<HomeFacts> = {}) => ({
  ...facts(changes),
  domain: 'one.example.test',
  listingId: '900000001',
});
const home = (homeId: string, links: KnownHome['links'], changes: Partial<HomeFacts> = {}) => ({
  ...facts(changes),
  homeId,
  links,
});
const link = (domain: string, listingId: string, active = true) => ({ domain, listingId, active });
const priced = (amount: number) => ({ ...facts(), price: { amount, currency: 'PEN' } });

const assertBothWays = (
  rule: (a: HomeFacts, b: HomeFacts) => boolean,
  expected: boolean,
  a: Partial<HomeFacts>,
  b: Partial<HomeFacts> = {},
) => {
  const pair = JSON.stringify([a, b]);
  assert.equal(rule(facts(a), facts(b)), expected, pair);
  assert.equal(rule(facts(b), facts(a)), expected, pair);
};

const DIFFERENT: Partial<HomeFacts>[] = [
  { addressKey: 'key-of-unit-503' },
  { areaM2: 60 },
  { bedrooms: 3 },
  { operation: 'sale' },
  { propertyType: 'house' },
  { bathrooms: 2 },
  { balcony: false },
  { parking: true },
];
const MISSING_PROOF: Partial<HomeFacts>[] = [
  { addressKey: null },
  { areaM2: null },
  { bedrooms: null },
  { operation: 'other' },
  { propertyType: 'other' },
  { rentalUnit: 'unknown' },
];
const ROOM_LIKE: Partial<HomeFacts>[] = [
  { rentalUnit: 'private_room', roommateOption: true },
  { rentalUnit: 'shared_room', roommateOption: true },
  { rentalUnit: 'unknown', roommateOption: true },
];

test('joins two whole homes with the same proof, even with different prices', () => {
  assert.equal(isSameHome(priced(1500), priced(1800)), true);
  assertBothWays(isSameHome, true, { bedrooms: 0 }, { bedrooms: 0 });
});

test('accepts missing bathrooms, balcony and parking', () => {
  assertBothWays(isSameHome, true, { bathrooms: null, balcony: null, parking: null });
});

test('keeps two homes apart when any compared fact differs', () => {
  for (const different of DIFFERENT) assertBothWays(isSameHome, false, different);
});

test('keeps two homes apart when a needed fact is missing on one side or on both', () => {
  for (const missing of MISSING_PROOF) {
    assertBothWays(isSameHome, false, missing);
    assertBothWays(isSameHome, false, missing, missing);
  }
});

test('never joins a room, not with a whole home and not with another room', () => {
  for (const room of ROOM_LIKE) {
    assertBothWays(isSameHome, false, room);
    assertBothWays(isSameHome, false, room, room);
  }
});

test('finds a contradiction in a different fact or a room, not in a missing fact', () => {
  for (const different of [...DIFFERENT, ...ROOM_LIKE]) assertBothWays(contradicts, true, different);
  for (const missing of [{}, ...MISSING_PROOF, { bathrooms: null, balcony: null, parking: null }]) {
    assertBothWays(contradicts, false, missing);
  }
});

test('finds the only home that matches', () => {
  const match = home('match', [link('two.example.test', '1')]);
  const neighbour = home('neighbour', [link('two.example.test', '2')], { addressKey: 'key-of-unit-503' });

  assert.equal(findHome(listing(), [neighbour, match]), match);
  assert.equal(findHome(listing(), [neighbour]), null);
  assert.equal(findHome(listing(), []), null);
});

test('chooses no home when two match, even if one is taken', () => {
  const free = home('free', [link('two.example.test', '1')]);
  const taken = home('taken', [link('one.example.test', '900000002')]);

  assert.equal(findHome(listing(), [free, { ...free, homeId: 'other' }]), null);
  assert.equal(findHome(listing(), [free, taken]), null);
});

test('chooses no home that has another active link of the same site', () => {
  const taken = home('taken', [link('two.example.test', '1'), link('one.example.test', '900000002')]);

  assert.equal(findHome(listing(), [taken]), null);
});

test('chooses a home whose link of the same site is delisted or is the listing itself', () => {
  const delisted = home('delisted', [link('one.example.test', '900000002', false)]);
  const own = home('own', [link('one.example.test', '900000001')]);

  assert.equal(findHome(listing(), [delisted]), delisted);
  assert.equal(findHome(listing(), [own]), own);
});
