import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MATCH_RULES,
  planMatches,
  type Join,
  type MatchHome,
  type Pair,
  type PictureUse,
} from '../src/services/match-homes';

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const THREE = 'three.example.test';
const HOST = 'photos.example.com';

const home = (homeId: string, site: string, changes: Partial<MatchHome> = {}): MatchHome => ({
  homeId,
  operation: 'rent',
  propertyType: 'apartment',
  price: { amount: 2500, currency: 'PEN' },
  areaM2: 60.5,
  bedrooms: 2,
  bathrooms: 1,
  district: 'Distrito Inventado',
  addressKey: null,
  balcony: true,
  parking: false,
  firstSeenAt: '2026-01-02T00:00:00.000Z',
  adverts: [{ site, url: `https://${site}/${homeId}` }],
  ...changes,
});

const uses = ({ homeId, operation, adverts }: MatchHome, ...keys: string[]): PictureUse[] =>
  adverts.flatMap(({ site }) => keys.map((key) => ({ homeId, offer: operation, site, host: HOST, key })));

const join = (homeA: string, homeB: string, pictures = 1): Join => ({ homeA, homeB, rule: 'same-file', pictures });

function plan(homes: MatchHome[], pictures: PictureUse[], joins: Join[] = [], keptApart: Pair[] = []) {
  return planMatches(homes, pictures, joins, keptApart, MATCH_RULES);
}

function planPair(changesOfA: Partial<MatchHome>, changesOfB: Partial<MatchHome>, joins: Join[] = []) {
  const a = home('a', ONE, changesOfA);
  const b = home('b', TWO, changesOfB);
  return plan([a, b], [...uses(a, 'p1'), ...uses(b, 'p1')], joins);
}

test('joins two adverts with the same file and equal facts under the home seen first', () => {
  const { join: joins, shownAs, report } = planPair({ firstSeenAt: '2026-01-03T00:00:00.000Z' }, {});

  assert.deepEqual(joins, [join('a', 'b')]);
  assert.deepEqual([...shownAs], [['a', 'b']]);
  assert.equal(report.rent.repeats, 1);
  assert.deepEqual([...report.rent.joinsBySites], [[`${ONE} + ${TWO}`, 1]]);
});

test('joins the same home on three sites, whatever the sites are called', () => {
  const homes = [home('a', ONE), home('b', TWO), home('c', 'a-new-site.example.test')];
  const { join: joins, shownAs } = plan(homes, homes.flatMap((each) => uses(each, 'p1', 'p2')));

  assert.deepEqual(joins, [join('a', 'b', 2), join('a', 'c', 2), join('b', 'c', 2)]);
  assert.deepEqual([...shownAs], [['b', 'a'], ['c', 'a']]);
});

test('keeps homes with equal facts apart without a common photo', () => {
  const a = home('a', ONE);
  const b = home('b', TWO);

  assert.deepEqual(plan([a, b], []).join, []);
  assert.deepEqual(plan([a, b], [...uses(a, 'p1'), ...uses(b, 'p2')]).join, []);
});

test('the same file name on another photo host proves nothing and is counted apart', () => {
  const a = home('a', ONE);
  const b = home('b', TWO);
  const elsewhere = uses(b, 'p1').map((use) => ({ ...use, host: 'other.example.com' }));
  const { join: joins, report } = plan([a, b], [...uses(a, 'p1'), ...elsewhere]);

  assert.deepEqual(joins, []);
  assert.deepEqual(report.rent.sameName, { pairs: 1, equalFacts: 1 });
  assert.deepEqual(report.rent.sameFile, { pairs: 0, equalFacts: 0 });
});

test('a picture on two homes of one site proves nothing', () => {
  const a = home('a', ONE);
  const neighbour = home('n', ONE, { areaM2: 80 });
  const b = home('b', TWO);
  const shared = [a, neighbour, b].flatMap((each) => uses(each, 'facade'));

  const { join: joins, report } = plan([a, neighbour, b], shared);
  assert.deepEqual(joins, []);
  assert.equal(report.rent.picturesSharedInOneSite, 1);
  assert.equal(report.rent.sameFile.pairs, 0);

  const own = [...shared, ...uses(a, 'p1'), ...uses(b, 'p1')];
  assert.deepEqual(plan([a, neighbour, b], own).join, [join('a', 'b')]);
});

test('a picture that a room of the site also uses proves nothing', () => {
  const [a, room, b] = [home('a', ONE), home('room', ONE), home('b', TWO)];
  const { join: joins, report } = plan([a, b], [a, room, b].flatMap((each) => uses(each, 'facade')));

  assert.deepEqual(joins, []);
  assert.equal(report.rent.picturesSharedInOneSite, 1);
});

test('a name that one host shares still counts for the pair on the other host', () => {
  const [a, neighbour, b] = [home('a', ONE), home('n', ONE), home('b', TWO)];
  const elsewhere = uses(neighbour, 'p1').map((use) => ({ ...use, host: 'other.example.com' }));
  const { sameName, sameFile } = plan([a, neighbour, b], [...uses(a, 'p1'), ...elsewhere, ...uses(b, 'p1')]).report.rent;

  assert.deepEqual([sameName.pairs, sameFile.pairs], [1, 1]);
});

test('the rent and the sale of one advert do not spoil its pictures, and never join', () => {
  const offers = [ONE, TWO].flatMap((site) => [
    home(`rent-${site}`, site),
    home(`sale-${site}`, site, { operation: 'sale' }),
  ]);
  const { join: joins, report } = plan(offers, offers.flatMap((each) => uses(each, 'p1')));

  assert.deepEqual(joins, [join(`rent-${ONE}`, `rent-${TWO}`), join(`sale-${ONE}`, `sale-${TWO}`)]);
  assert.equal(report.rent.joins, 1);
  assert.equal(report.sale.joins, 1);
});

test('units with the same photos on both sites stay apart', () => {
  const units = [home('a1', ONE), home('a2', ONE), home('b1', TWO), home('b2', TWO)];

  assert.deepEqual(plan(units, units.flatMap((unit) => uses(unit, 'p1', 'p2'))).join, []);
});

test('a home with two possible partners on one site joins neither', () => {
  const a = home('a', ONE);
  const units = [home('b1', TWO), home('b2', TWO)];
  const pictures = [...uses(a, 'p1', 'p2', 'p3'), ...uses(units[0], 'p1', 'p3'), ...uses(units[1], 'p2')];
  const { join: joins, report } = plan([a, ...units], pictures);

  assert.deepEqual(joins, []);
  assert.equal(report.rent.severalPartners, 2);
});

const SECOND_PARTNERS: Partial<MatchHome>[] = [
  { areaM2: null },
  { price: null },
  { price: { amount: 2600, currency: 'PEN' } },
];

for (const changes of SECOND_PARTNERS) {
  test(`a second partner with ${JSON.stringify(changes)} also stops the join`, () => {
    const [a, b1, b2] = [home('a', ONE), home('b1', TWO), home('b2', TWO, changes)];
    const { join: joins, report } = plan([a, b1, b2], [...uses(a, 'p1', 'p2'), ...uses(b1, 'p1'), ...uses(b2, 'p2')]);

    assert.deepEqual(joins, []);
    assert.equal(report.rent.severalPartners, 1);
  });
}

test('a home of the site that contradicts is not a second partner', () => {
  const [a, b1, b2] = [home('a', ONE), home('b1', TWO), home('b2', TWO, { bedrooms: 3 })];
  const pictures = [...uses(a, 'p1', 'p2'), ...uses(b1, 'p1'), ...uses(b2, 'p2')];

  assert.deepEqual(plan([a, b1, b2], pictures).join, [join('a', 'b1')]);
});

const CONTRADICTIONS: [keyof MatchHome, Partial<MatchHome>][] = [
  ['district', { district: 'Otro Distrito' }],
  ['bedrooms', { bedrooms: 3 }],
  ['areaM2', { areaM2: 61 }],
  ['propertyType', { propertyType: 'house' }],
  ['bathrooms', { bathrooms: 2 }],
  ['parking', { parking: true }],
  ['balcony', { balcony: false }],
  ['addressKey', { addressKey: 'key-of-unit-503' }],
];

for (const [fact, changes] of CONTRADICTIONS) {
  test(`a different ${fact} keeps homes with the same file apart, is counted, and ends a join`, () => {
    const stated = { addressKey: 'key-of-unit-502' };
    const { join: joins, report } = planPair(stated, { ...stated, ...changes });

    assert.deepEqual(joins, []);
    assert.equal(report.rent.contradictions.pairs, 1);
    assert.deepEqual([...report.rent.contradictions.facts], [[fact, 1]]);

    const later = planPair(stated, { ...stated, ...changes }, [join('a', 'b')]);
    assert.deepEqual(later.separate, [{ homeA: 'a', homeB: 'b' }]);
    assert.equal(later.shownAs.size, 0);
  });
}

test('contradictions are also counted among the pairs with equal facts', () => {
  const { contradictionsWithEqualFacts: bathrooms } = planPair({}, { bathrooms: 2 }).report.rent;
  const { contradictionsWithEqualFacts: area } = planPair({}, { areaM2: 61 }).report.rent;

  assert.deepEqual([bathrooms.pairs, [...bathrooms.facts]], [1, [['bathrooms', 1]]]);
  assert.equal(area.pairs, 0);
});

const NOT_EQUAL: Partial<MatchHome>[] = [
  { price: { amount: 2600, currency: 'PEN' } },
  { price: { amount: 2500, currency: 'USD' } },
  { price: null },
  { areaM2: null },
  { bedrooms: null },
  { district: null },
];

for (const changes of NOT_EQUAL) {
  test(`${JSON.stringify(changes)} prevents a join but doesn't end one`, () => {
    assert.deepEqual(planPair({}, changes).join, []);

    const later = planPair({}, changes, [join('a', 'b')]);
    assert.deepEqual(later.separate, []);
    assert.deepEqual([...later.shownAs], [['b', 'a']]);
  });
}

test('facts and currency that neither home states are not equal', () => {
  const unstated = { price: { amount: 2500, currency: null } };
  assert.deepEqual(planPair(unstated, unstated).join, []);
  assert.deepEqual(planPair({ areaM2: null }, { areaM2: null }).join, []);
});

test('a removed photo or a delisting does not end a join', () => {
  const a = home('a', ONE);
  const delisted = home('b', TWO, { adverts: [] });
  const { separate, shownAs } = plan([a, delisted], [], [join('a', 'b')]);

  assert.deepEqual(separate, []);
  assert.deepEqual([...shownAs], [['b', 'a']]);
});

test('homes that separated join again once their facts agree', () => {
  assert.equal(planPair({}, { bedrooms: 3 }, [join('a', 'b')]).separate.length, 1);
  assert.deepEqual(planPair({}, {}).join, [join('a', 'b')]);
});

test('a stored join is not planned again', () => {
  const { join: joins, separate, shownAs } = planPair({}, {}, [join('a', 'b')]);

  assert.deepEqual([joins, separate], [[], []]);
  assert.deepEqual([...shownAs], [['b', 'a']]);
});

test('a pair kept apart never joins, directly or through a third home', () => {
  const homes = [home('a', ONE), home('b', TWO), home('c', THREE)];
  const pictures = homes.flatMap((each) => uses(each, 'p1'));
  const keptApart = [{ homeA: 'a', homeB: 'b' }];

  const fresh = plan(homes, pictures, [], keptApart);
  assert.deepEqual(fresh.join, [join('a', 'c')]);
  assert.deepEqual([...fresh.shownAs], [['c', 'a']]);

  const stored = plan(homes, pictures, [join('a', 'b'), join('a', 'c'), join('b', 'c')], keptApart);
  assert.deepEqual(stored.separate, [{ homeA: 'a', homeB: 'b' }, { homeA: 'b', homeB: 'c' }]);
});

test('no chain puts two homes that contradict each other in one group: the strongest pair wins', () => {
  const a = home('a', ONE, { bathrooms: 1 });
  const b = home('b', TWO, { bathrooms: null });
  const c = home('c', THREE, { bathrooms: 2 });
  const pictures = [...uses(a, 'p1'), ...uses(b, 'p1', 'p2', 'p3'), ...uses(c, 'p2', 'p3')];
  const { join: joins, report } = plan([a, b, c], pictures);

  assert.deepEqual(joins, [join('b', 'c', 2)]);
  assert.equal(report.rent.groupDisagrees, 1);
});

test('no chain puts two active homes of one site in one group', () => {
  const a = home('a', ONE);
  const b = home('b', TWO);
  const c = home('c', THREE);
  const d = home('d', ONE);
  const pictures = [...uses(a, 'p1', 'p2'), ...uses(b, 'p1', 'p2', 'p3', 'p4'), ...uses(c, 'p3', 'p4', 'p5'), ...uses(d, 'p5')];

  assert.deepEqual(plan([a, b, c, d], pictures).join, [join('a', 'b', 2), join('b', 'c', 2)]);
});

test('homes that share a site are not a pair, and a rule that is off joins nothing', () => {
  const both = home('a', ONE, { adverts: [ONE, TWO].map((site) => ({ site, url: `https://${site}/a` })) });
  const b = home('b', TWO);
  const onlyOnOne = uses(home('a', ONE), 'p1');
  assert.equal(plan([both, b], [...onlyOnOne, ...uses(b, 'p1')]).report.rent.sameFile.pairs, 0);

  const a = home('a', ONE);
  assert.deepEqual(planMatches([a, b], [...uses(a, 'p1'), ...uses(b, 'p1')], [], [], []).join, []);
});

test('a stored join of a home that can no longer be read ends', () => {
  const { separate, shownAs } = plan([home('a', ONE)], [], [join('a', 'gone')]);

  assert.deepEqual(separate, [{ homeA: 'a', homeB: 'gone' }]);
  assert.equal(shownAs.size, 0);
});

test('a delisted home gives its group the code but is not counted as a repeated home', () => {
  const homes = [home('a', ONE, { adverts: [] }), home('b', TWO)];
  const { shownAs, report } = plan(homes, [], [join('a', 'b')]);

  assert.deepEqual([...shownAs], [['b', 'a']]);
  assert.deepEqual([report.rent.homes, report.rent.repeats], [1, 0]);
});
