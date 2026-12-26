import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planHomeCorrections, planHomeWrites, type Home, type HomeCorrections, type HomeWrites } from '../src/turso/plan-home-writes';
import type { RealEstateListing } from '../src/types/real-estate.types';

const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
const listing = (facts: Partial<RealEstateListing> = {}): RealEstateListing => ({
  listingId: '900000001',
  domain: 'one.example.test',
  url: 'https://one.example.test/900000001',
  operation: 'rent',
  propertyType: 'apartment',
  price: { amount: 1500, currency: 'PEN', usdAmount: null },
  maintenance: null,
  areaM2: 60.5,
  bedrooms: 2,
  bathrooms: 1,
  district: 'Distrito Inventado',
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
  addressKey: 'key-of-unit-502',
  ...facts,
});
const elsewhere = (facts: Partial<RealEstateListing> = {}) =>
  listing({ listingId: '800000001', domain: 'two.example.test', url: 'https://two.example.test/800000001', ...facts });
const asking = (amount: number, currency: 'PEN' | 'USD' | null = 'PEN', usdAmount: number | null = null) => ({
  price: { amount, currency, usdAmount },
});

function plan(homes: Home[], day: number, ...listings: RealEstateListing[]): HomeWrites {
  const ids = Array.from({ length: listings.length }, (_, index) => `home-${day}-${index}`);
  return planHomeWrites({ listings, homes, observedAt: at(day), newHomeId: () => ids.shift() ?? 'no-more-ids' });
}

const homesAfter = ({ newHomes, changedHomes }: HomeWrites) => [...changedHomes, ...newHomes];
const sharedHome = () => homesAfter(plan(homesAfter(plan([], 1, listing())), 2, elsewhere()));
const delist = (home: Home, ...domains: string[]): Home => ({
  ...home,
  links: home.links.map((link) =>
    domains.includes(link.domain) ? { ...link, active: false, delistedAt: at(3) } : link,
  ),
});
const linkIds = (home: Home) => home.links.map(({ listingId }) => listingId);

test('a new listing gets a home, a link and a first price', () => {
  const writes = plan([], 1, listing());

  assert.deepEqual(writes.newHomes.map(({ homeId }) => homeId), ['home-1-0']);
  assert.deepEqual(writes.newLinks.map(({ homeId, listingId }) => [homeId, listingId]), [['home-1-0', '900000001']]);
  assert.deepEqual(writes.newPrices, [
    { homeId: 'home-1-0', observedAt: at(1), amount: 1500, currency: 'PEN', usdAmount: null },
  ]);
  assert.deepEqual([writes.changedHomes, writes.changedLinks], [[], []]);
});

test('a home with one active link becomes what the newest page says, missing facts too', () => {
  const [home] = homesAfter(plan([], 1, listing({ petsAllowed: true })));

  const { changedHomes, newPrices } = plan([home], 2, listing({ bathrooms: null, areaM2: 61, price: null }));

  const [{ petsAllowed, bathrooms, areaM2, price }] = changedHomes;
  assert.deepEqual([petsAllowed, bathrooms, areaM2, price], [null, null, 61, null]);
  assert.deepEqual(newPrices, []);
});

test('in a shared home the lead updates what it states and the others only fill what is missing', () => {
  const [home] = sharedHome();

  const [filled] = homesAfter(plan([home], 3, elsewhere({ petsAllowed: true, district: 'Otro Distrito' })));
  assert.deepEqual([filled.petsAllowed, filled.district], [true, 'Distrito Inventado']);

  const [led] = homesAfter(plan([filled], 4, listing({ petsAllowed: false, district: null })));
  assert.deepEqual([led.petsAllowed, led.district], [false, 'Distrito Inventado']);

  const [again] = homesAfter(plan([led], 5, elsewhere({ petsAllowed: true })));
  assert.equal(again.petsAllowed, false);
});

test('two sites that disagree about furniture stay one home, which says what the first one says', () => {
  const [home] = sharedHome();

  const [silentLead] = homesAfter(plan([home], 3, elsewhere({ furnished: false })));
  assert.equal(silentLead.furnished, false);

  const [led] = homesAfter(plan([silentLead], 4, listing({ furnished: true })));
  const later = plan([led], 5, elsewhere({ furnished: false }));
  const [again] = homesAfter(later);
  assert.deepEqual([again.furnished, linkIds(again), later.newHomes], [true, ['900000001', '800000001'], []]);

  const [silent] = homesAfter(plan([again], 6, listing({ furnished: null }), elsewhere({ furnished: null })));
  assert.equal(silent.furnished, true);
});

test('two sites that disagree about fridge or washing machine stay one home, which says what the first one says', () => {
  const [home] = sharedHome();

  const [silentLead] = homesAfter(plan([home], 3, elsewhere({ fridge: false, washingMachine: true })));
  assert.deepEqual([silentLead.fridge, silentLead.washingMachine], [false, true]);

  const [led] = homesAfter(plan([silentLead], 4, listing({ fridge: true, washingMachine: false })));
  const later = plan([led], 5, elsewhere({ fridge: false, washingMachine: true }));
  const [again] = homesAfter(later);
  assert.deepEqual(
    [again.fridge, again.washingMachine, linkIds(again), later.newHomes],
    [true, false, ['900000001', '800000001'], []],
  );

  const [silent] = homesAfter(
    plan([again], 6, listing({ fridge: null, washingMachine: null }), elsewhere({ fridge: null, washingMachine: null })),
  );
  assert.deepEqual([silent.fridge, silent.washingMachine], [true, false]);
});

test('a card from a list page keeps what the listing page said and updates the price', () => {
  const [home] = homesAfter(
    plan([], 1, listing({ rentalUnit: 'shared_room', roommateOption: true, petsAllowed: true, ...asking(700) })),
  );
  const card = listing({ cardOnly: true, rentalUnit: 'private_room', roommateOption: true, ...asking(800) });

  const { changedHomes, newPrices } = plan([home], 2, { ...card, petsAllowed: null });

  const [{ rentalUnit, petsAllowed, price }] = changedHomes;
  assert.deepEqual([rentalUnit, petsAllowed, price?.amount], ['shared_room', true, 800]);
  assert.deepEqual(newPrices.map(({ amount }) => amount), [800]);
});

test('a card title of another kind adds no bedrooms and splits no shared home', () => {
  const [room] = homesAfter(plan([], 1, listing({ rentalUnit: 'private_room', roommateOption: true, bedrooms: null })));
  const studio = listing({ cardOnly: true, rentalUnit: 'whole_home', propertyType: 'apartment', bedrooms: 0 });

  const [{ rentalUnit, bedrooms }] = plan([room], 2, studio).changedHomes;
  const [shared] = sharedHome();
  const { newHomes } = plan([shared], 3, listing({ cardOnly: true, rentalUnit: 'private_room', roommateOption: true }));

  assert.deepEqual([rentalUnit, bedrooms, newHomes], ['private_room', null, []]);
});

test('a source that says nothing about utilities keeps what another said, and never mixes two statements', () => {
  const bills = ({ billsIncluded, billsCovered, billsCoveredBy }: Home) => [billsIncluded, billsCovered, billsCoveredBy];
  const covered: Partial<RealEstateListing> = {
    billsIncluded: 'some',
    billsCovered: ['water'],
    billsCoveredBy: 'maintenance',
  };
  const [filled] = homesAfter(plan(sharedHome(), 3, elsewhere(covered)));
  const [kept] = homesAfter(plan([filled], 4, listing()));
  const [separate] = homesAfter(plan([kept], 5, listing({ billsIncluded: 'none' })));

  assert.deepEqual(bills(filled), ['some', ['water'], 'maintenance']);
  assert.deepEqual(bills(kept), ['some', ['water'], 'maintenance']);
  assert.deepEqual(bills(separate), ['none', null, null]);
});

test('a card that says a listing of unknown kind is a room takes away the facts of the whole flat', () => {
  const unknown = { rentalUnit: 'unknown', bedrooms: 3, bathrooms: 2, areaM2: 90 } as const;
  const [home] = homesAfter(plan([], 1, listing({ ...unknown, petsAllowed: true })));
  const bare = { cardOnly: true, roommateOption: true, bedrooms: null, bathrooms: null, areaM2: null } as const;

  for (const rentalUnit of ['private_room', 'shared_room', 'unknown'] as const) {
    const [room] = plan([home], 2, listing({ ...bare, rentalUnit })).changedHomes;
    assert.deepEqual(
      [room.rentalUnit, room.bedrooms, room.bathrooms, room.areaM2, room.petsAllowed],
      [rentalUnit, null, null, null, true],
    );
  }

  const [silent] = plan([home], 2, listing({ ...bare, rentalUnit: 'unknown', roommateOption: null })).changedHomes;
  assert.deepEqual([silent.rentalUnit, silent.bedrooms, silent.bathrooms, silent.areaM2], ['unknown', 3, 2, 90]);
});

test('a room card drops the facts of the whole flat and keeps or replaces the utilities as one statement', () => {
  const flat = { rentalUnit: 'unknown', bedrooms: 3, bathrooms: 2, areaM2: 90 } as const;
  const covered: Partial<RealEstateListing> = { billsIncluded: 'some', billsCovered: ['water'], billsCoveredBy: 'maintenance' };
  const [home] = homesAfter(plan([], 1, listing({ ...flat, ...covered })));
  const card = { cardOnly: true, rentalUnit: 'private_room', roommateOption: true, bedrooms: null, bathrooms: null, areaM2: null } as const;
  const after = (facts: Partial<RealEstateListing>) => {
    const [room] = plan([home], 2, listing({ ...card, ...facts })).changedHomes;
    return [room.bedrooms, room.bathrooms, room.areaM2, room.billsIncluded, room.billsCovered, room.billsCoveredBy];
  };

  assert.deepEqual(after({}), [null, null, null, 'some', ['water'], 'maintenance']);
  assert.deepEqual(after({ billsIncluded: 'none' }), [null, null, null, 'none', null, null]);
});

test('a card keeps the bedrooms, bathrooms and area of a whole home or studio', () => {
  for (const bedrooms of [0, 2]) {
    const [home] = homesAfter(plan([], 1, listing({ bedrooms })));
    const card = listing({ cardOnly: true, bedrooms: null, bathrooms: null, areaM2: null });

    const [after] = plan([home], 2, card).changedHomes;

    assert.deepEqual([after.bedrooms, after.bathrooms, after.areaM2], [bedrooms, 1, 60.5]);
  }
});

test('a card keeps the area of the room and the bathroom type it does not state', () => {
  const room = { rentalUnit: 'private_room', roommateOption: true, bedrooms: null, bathrooms: null } as const;
  const [home] = homesAfter(plan([], 1, listing({ ...room, areaM2: 12, bathroomType: 'private' })));
  const after = (facts: Partial<RealEstateListing>) => {
    const [{ areaM2, bathroomType }] = plan([home], 2, listing({ ...room, cardOnly: true, areaM2: null, ...facts })).changedHomes;
    return [areaM2, bathroomType];
  };

  assert.deepEqual(after({}), [12, 'private']);
  assert.deepEqual(after({ bathroomType: 'shared' }), [12, 'shared']);
});

test('a card without a price keeps the one already saved', () => {
  const [home] = homesAfter(plan([], 1, listing(asking(700))));

  const { changedHomes, changedLinks, newPrices } = plan([home], 2, listing({ cardOnly: true, price: null }));

  assert.deepEqual([changedHomes[0].price?.amount, changedLinks[0].price?.amount, newPrices], [700, 700, []]);
});

test('an unstated operation or property type never replaces a stated one', () => {
  const [home] = homesAfter(plan(sharedHome(), 3, listing({ operation: 'other', propertyType: 'other' })));

  assert.deepEqual([home.operation, home.propertyType], ['rent', 'apartment']);
});

test('what is rented, the flag and the evidence come together from one link', () => {
  const [home] = sharedHome();
  const rental = ({ rentalUnit, roommateOption, rentalEvidence }: Home) => [rentalUnit, roommateOption, rentalEvidence];
  const evidence = { source: 'words', value: 'departamento completo' } as const;
  const stated = { roommateOption: false, rentalEvidence: evidence };

  const [silentLead] = homesAfter(plan([home], 3, listing({ rentalUnit: 'unknown' })));
  assert.deepEqual(rental(silentLead), ['whole_home', null, null]);

  const [follower] = homesAfter(plan([home], 3, elsewhere(stated)));
  assert.deepEqual(rental(follower), ['whole_home', null, null]);

  const [lead] = homesAfter(plan([home], 3, listing(stated)));
  assert.deepEqual(rental(lead), ['whole_home', false, evidence]);
});

test('only a real change of the price the lead asks adds a price', () => {
  const [home] = homesAfter(plan([], 1, listing(asking(3700, 'PEN', 1000))));
  const added = (facts: Partial<RealEstateListing>) => plan([home], 2, listing(facts)).newPrices.length;

  assert.equal(added(asking(3700, 'PEN', 1000)), 0);
  assert.equal(added(asking(3800, 'PEN', 1000)), 0);
  assert.equal(added(asking(3700, 'PEN', 1100)), 1);
  assert.equal(added(asking(3700, 'PEN')), 0);
  assert.equal(added(asking(3700, 'USD')), 1);
  assert.equal(added(asking(3800, 'PEN')), 1);
  assert.equal(added({ price: null }), 0);
});

test('a price that comes back after a page without it adds nothing', () => {
  const [home] = homesAfter(plan(homesAfter(plan([], 1, listing())), 2, listing({ price: null })));

  const { changedHomes, newPrices } = plan([home], 3, listing());

  assert.equal(changedHomes[0].price?.amount, 1500);
  assert.deepEqual(newPrices, []);
});

test('while the lead asks no price the home shows the current price of the next link, outside the history', () => {
  const [home] = sharedHome();
  const collect = (from: Home, day: number, page: RealEstateListing) => {
    const { changedHomes, newPrices } = plan([from], day, page);
    assert.deepEqual(newPrices, []);
    return changedHomes[0];
  };

  const silentLead = collect(home, 3, listing({ price: null }));
  const first = collect(silentLead, 4, elsewhere(asking(1800)));
  const second = collect(first, 5, elsewhere(asking(1700)));
  const again = collect(second, 6, listing({ price: null }));
  const nobody = collect(again, 7, elsewhere({ price: null }));

  assert.deepEqual(
    [first, second, again, nobody].map(({ price }) => price?.amount),
    [1800, 1700, 1700, undefined],
  );
  assert.equal(collect(nobody, 8, listing()).price?.amount, 1500);
});

test('when the lead is delisted the next link leads from its next collection', () => {
  const [home] = sharedHome();
  const left = delist(home, 'one.example.test');

  const { changedHomes, newPrices } = plan([left], 4, elsewhere({ ...asking(1800), petsAllowed: true }));

  assert.deepEqual([changedHomes[0].price?.amount, changedHomes[0].petsAllowed], [1800, true]);
  assert.deepEqual(newPrices.map(({ amount }) => amount), [1800]);
});

test('a link that contradicts its shared home leaves, whether it leads or not', () => {
  const [home] = sharedHome();

  for (const leaving of [listing({ bedrooms: 3 }), elsewhere({ parking: true, areaM2: 80 })]) {
    const { newHomes, changedHomes, newLinks, changedLinks } = plan([home], 3, leaving);

    assert.deepEqual(newHomes.map(linkIds), [[leaving.listingId]]);
    assert.deepEqual(changedHomes.map(({ homeId }) => homeId), [home.homeId]);
    assert.equal(changedHomes[0].links.some(({ listingId }) => listingId === leaving.listingId), false);
    assert.deepEqual(newLinks, []);
    assert.deepEqual(changedLinks.map(({ homeId }) => homeId), ['home-3-0']);
  }
});

test('a link that leaves joins another home when exactly one matches', () => {
  const other = homesAfter(plan([], 2, elsewhere({ listingId: '800000009', addressKey: 'key-of-unit-503' })));
  const [home] = sharedHome();

  const { newHomes, changedHomes } = plan([home, ...other], 3, listing({ addressKey: 'key-of-unit-503' }));

  assert.deepEqual(newHomes, []);
  assert.deepEqual(changedHomes.map(linkIds), [['800000001'], ['800000009', '900000001']]);
});

test('a missing address or area does not make a link leave', () => {
  const [home, ...others] = homesAfter(plan(sharedHome(), 3, listing({ addressKey: null, areaM2: null })));

  assert.deepEqual(others, []);
  assert.deepEqual([home.links.length, home.addressKey, home.areaM2], [2, 'key-of-unit-502', 60.5]);
});

test('a listing with a new id joins the home whose old link of that site is delisted', () => {
  const [home] = sharedHome();
  const returned = listing({ listingId: '900000002' });

  assert.equal(plan([home], 4, returned).newHomes.length, 1);

  const { newHomes, changedHomes } = plan([delist(home, 'one.example.test')], 4, returned);
  assert.deepEqual(newHomes, []);
  assert.deepEqual(changedHomes.map(linkIds), [['900000001', '800000001', '900000002']]);
});

test('an old link leaves when it returns to a home with a newer active link of its site', () => {
  const [home] = sharedHome();
  const [replaced] = homesAfter(plan([delist(home, 'one.example.test')], 4, listing({ listingId: '900000002' })));

  const { newHomes, changedHomes } = plan([replaced], 5, listing());

  assert.deepEqual(newHomes.map(linkIds), [['900000001']]);
  assert.deepEqual(changedHomes.map(linkIds), [['800000001', '900000002']]);
});

test('the link seen first leads even when its page is stored later', () => {
  const [home] = homesAfter(plan([], 2, elsewhere(asking(1800))));

  const { changedHomes, newPrices } = plan([home], 1, listing());

  assert.deepEqual(
    [changedHomes[0].price?.amount, changedHomes[0].firstSeenAt, changedHomes[0].lastSeenAt],
    [1500, at(1), at(2)],
  );
  assert.deepEqual(newPrices, []);
  assert.deepEqual(plan(changedHomes, 3, listing()).newPrices.map(({ amount }) => amount), [1500]);
});

test('a listing already seen at that time or later changes nothing', () => {
  const [home] = homesAfter(plan([], 2, listing()));
  const nothing: HomeWrites = { newHomes: [], changedHomes: [], newLinks: [], changedLinks: [], newPrices: [] };

  assert.deepEqual(plan([home], 2, listing(asking(1400))), nothing);
  assert.deepEqual(plan([home], 1, listing(asking(1400))), nothing);
});

test('two active listings of one site at one address stay as two homes', () => {
  const { newHomes } = plan([], 1, listing(), listing({ listingId: '900000002' }));

  assert.deepEqual(newHomes.map(linkIds), [['900000001'], ['900000002']]);
});

function correct(homes: Home[], day: number, ...listings: RealEstateListing[]): HomeCorrections {
  const ids = Array.from({ length: listings.length }, (_, index) => `new-${day}-${index}`);
  return planHomeCorrections({ listings, homes, observedAt: at(day), newHomeId: () => ids.shift() ?? 'no-more-ids' });
}

test('correcting the latest sighting updates facts and newest price in place without an extra price row', () => {
  const [home] = homesAfter(plan([], 2, listing({ bedrooms: 1, ...asking(1500, 'PEN', 400) })));

  const writes = correct([home], 2, listing({ bedrooms: 2, addressKey: 'different-key', ...asking(1600, 'PEN', 400) }));

  assert.equal(writes.newHomes.length, 0);
  assert.equal(writes.newPrices.length, 0);
  assert.equal(writes.removedPrices.length, 0);
  assert.equal(writes.changedHomes[0].bedrooms, 2);
  assert.equal(writes.changedHomes[0].addressKey, 'key-of-unit-502');
  assert.equal(writes.changedHomes[0].active, true);
  assert.equal(writes.changedHomes[0].lastSeenAt, at(2));
  assert.deepEqual(writes.changedPrices, [
    { homeId: 'home-2-0', observedAt: at(2), amount: 1600, currency: 'PEN', usdAmount: 400 },
  ]);
});

test('correcting a latest sighting whose price was repeated from an earlier day updates that price in place', () => {
  const [day1] = homesAfter(plan([], 1, listing(asking(1500))));
  const [day2] = homesAfter(plan([day1], 2, listing(asking(1500))));

  const writes = correct([day2], 2, listing(asking(1700)));

  assert.equal(writes.newPrices.length, 0);
  assert.deepEqual(writes.changedPrices, [
    { homeId: 'home-1-0', observedAt: at(1), amount: 1700, currency: 'PEN', usdAmount: null },
  ]);
});

test('correcting a latest sighting removes its price row when the fixed parser finds no price', () => {
  const [home] = homesAfter(plan([], 2, listing(asking(1500))));

  const writes = correct([home], 2, listing({ price: null }));

  assert.equal(writes.changedHomes[0].price, null);
  assert.deepEqual(writes.removedPrices, [{ homeId: 'home-2-0', observedAt: at(2) }]);
});

test('correcting an older or earlier sighting than lastSeenAt changes nothing', () => {
  const [home] = homesAfter(plan([], 2, listing(asking(1500))));
  const nothing: HomeCorrections = {
    newHomes: [],
    changedHomes: [],
    newLinks: [],
    changedLinks: [],
    newPrices: [],
    changedPrices: [],
    removedPrices: [],
  };

  assert.deepEqual(correct([home], 1, listing(asking(1800))), nothing);
  assert.deepEqual(correct([home], 3, listing(asking(1800))), nothing);
  assert.deepEqual(correct([home], 2, listing(asking(1500))), nothing);
});

test('correcting a missed listing adds it with that page date and never merges with an existing home', () => {
  const [existing] = homesAfter(plan([], 1, listing()));

  const writes = correct([existing], 2, elsewhere());

  assert.equal(writes.changedHomes.length, 0);
  assert.equal(writes.newHomes.length, 1);
  assert.deepEqual(
    [writes.newHomes[0].homeId, writes.newHomes[0].firstSeenAt, writes.newHomes[0].lastSeenAt],
    ['new-2-0', at(2), at(2)],
  );
  assert.deepEqual(writes.newLinks.map(({ homeId, listingId }) => [homeId, listingId]), [['new-2-0', '800000001']]);
  assert.deepEqual(writes.newPrices, [
    { homeId: 'new-2-0', observedAt: at(2), amount: 1500, currency: 'PEN', usdAmount: null },
  ]);
});

test('correcting a shared home keeps active links separate and only the lead updates lastPrice', () => {
  const [home] = sharedHome();

  const secondary = correct([home], 2, elsewhere({ petsAllowed: true, ...asking(1900) }));
  assert.equal(secondary.changedHomes[0].petsAllowed, true);
  assert.equal(secondary.changedPrices.length, 0);
  assert.equal(secondary.changedLinks[0].price?.amount, 1900);

  const lead = correct([home], 1, listing({ petsAllowed: false, ...asking(1650) }));
  assert.equal(lead.changedHomes[0].petsAllowed, false);
  assert.deepEqual(lead.changedPrices, [
    { homeId: 'home-1-0', observedAt: at(1), amount: 1650, currency: 'PEN', usdAmount: null },
  ]);
});

test('correcting a delisted single-link home corrects facts without reviving it', () => {
  const [home] = homesAfter(plan([], 1, listing({ bedrooms: 1 })));
  const delisted: Home = { ...delist(home, 'one.example.test'), active: false, delistedAt: at(5) };

  const writes = correct([delisted], 1, listing({ bedrooms: 3, ...asking(1600) }));

  assert.equal(writes.changedHomes[0].bedrooms, 3);
  assert.equal(writes.changedHomes[0].active, false);
  assert.equal(writes.changedHomes[0].delistedAt, at(5));
  assert.equal(writes.changedLinks[0].active, false);
  assert.equal(writes.changedLinks[0].delistedAt, at(3));
  assert.equal(writes.changedPrices[0].amount, 1600);
});

test('correcting a shared home lead to no price falls back to the secondary active price without deleting home_prices', () => {
  const [day1] = homesAfter(plan([], 1, listing(asking(1500))));
  const [shared] = homesAfter(plan([day1], 2, elsewhere(asking(1800))));

  const writes = correct([shared], 1, listing({ price: null }));

  assert.equal(writes.removedPrices.length, 0);
  assert.equal(writes.changedHomes[0].price?.amount, 1800);
  assert.deepEqual(writes.changedPrices, [
    { homeId: 'home-1-0', observedAt: at(1), amount: 1800, currency: 'PEN', usdAmount: null },
  ]);
});

test('correcting only home facts does not emit a redundant link update', () => {
  const [home] = homesAfter(plan([], 1, listing({ bedrooms: 1 })));

  const writes = correct([home], 1, listing({ bedrooms: 2 }));

  assert.equal(writes.changedHomes[0].bedrooms, 2);
  assert.deepEqual(writes.changedLinks, []);
});

test('keeps a stored address when a later listing omits it, and lets the lead link replace it', () => {
  const [single] = homesAfter(plan([], 1, listing({ address: 'Av. Ejemplo 123' })));
  const [afterSilence] = plan([single], 2, listing({ address: null })).changedHomes;
  assert.equal(afterSilence.address, 'Av. Ejemplo 123');

  const [shared] = homesAfter(plan([single], 2, elsewhere({ address: 'Av. Otra 456' })));
  assert.equal(shared.address, 'Av. Ejemplo 123');

  const [empty] = homesAfter(plan([], 1, listing({ address: null })));
  const [filledByOther] = homesAfter(plan([empty], 2, elsewhere({ address: 'Av. Otra 456' })));
  assert.equal(filledByOther.address, 'Av. Otra 456');

  const [replacedByLead] = plan([filledByOther], 3, listing({ address: 'Av. Lead 789' })).changedHomes;
  assert.equal(replacedByLead.address, 'Av. Lead 789');
});

test('matches and splits homes the same way regardless of readable address spelling', () => {
  const [home] = homesAfter(plan([], 1, listing({ address: 'Av. Ejemplo 123' })));
  const writes = plan([home], 2, elsewhere({ address: 'Avenida Ejemplo Nro. 123' }));

  assert.equal(writes.newHomes.length, 0);
  assert.equal(writes.changedHomes[0].links.length, 2);
});
