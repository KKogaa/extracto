import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOOK_RULES, planByLook, type LookRule } from '../src/services/match-by-look';
import type { MatchHome, Pair } from '../src/services/match-homes';
import type { LookUse } from '../src/services/same-pictures';

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const THREE = 'three.example.test';

const home = (homeId: string, site: string, changes: Partial<MatchHome> = {}): MatchHome => ({
  homeId,
  operation: 'rent',
  propertyType: 'apartment',
  price: { amount: 2000, currency: 'PEN' },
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

const PICTURES = ['0f0f0f0f0f0f0f0f', 'f0f0f0f000000000', '00000000ffffffff', 'ffff0000ffff0000'];

const withBitsChanged = (hash: string, bits: number) =>
  (BigInt(`0x${hash}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, '0');

const looksOf = ({ homeId, operation, adverts }: MatchHome, pictures: number[], bits = 0): LookUse[] =>
  adverts.flatMap(({ site }) =>
    pictures.map((picture) => {
      const hash = withBitsChanged(PICTURES[picture], bits);
      return { homeId, offer: operation, site, host: `photos.${site}`, key: `${homeId}-${picture}`, hash: { phash: hash, dhash: hash } };
    }),
  );

const plan = (homes: MatchHome[], looks: LookUse[], keptApart: Pair[] = []) => planByLook({ homes, pictures: [], keptApart }, looks);

function joined(homes: MatchHome[], looks: LookUse[], keptApart: Pair[] = []): Record<LookRule, string[]> {
  const { join } = plan(homes, looks, keptApart);
  const [picture, miss, site] = LOOK_RULES.map((rule) => join[rule].map(({ homeA, homeB }) => `${homeA}+${homeB}`));
  return { 'same-picture': picture, 'near-miss': miss, 'same-site': site };
}

const NOTHING = { 'same-picture': [], 'near-miss': [], 'same-site': [] };

test('joins homes of different photo hosts by two pictures that look the same, whatever the sites are called', () => {
  const homes = [home('a', ONE), home('b', 'a-new-site.example.test')];

  assert.deepEqual(joined(homes, [...looksOf(homes[0], [0, 1]), ...looksOf(homes[1], [0, 1], 6)]), {
    ...NOTHING,
    'same-picture': ['a+b'],
  });
  assert.deepEqual(joined(homes, [...looksOf(homes[0], [0]), ...looksOf(homes[1], [0])]), NOTHING);
  assert.deepEqual(joined(homes, [...looksOf(homes[0], [0, 1]), ...looksOf(homes[1], [0, 1], 7)]), NOTHING);
});

test('a home without photos stays apart until its photos arrive', () => {
  const homes = [home('a', ONE), home('b', TWO)];

  assert.deepEqual(joined(homes, looksOf(homes[0], [0, 1])), NOTHING);
  assert.deepEqual(joined(homes, homes.flatMap((each) => looksOf(each, [0, 1])))['same-picture'], ['a+b']);
});

test('plain pictures prove nothing', () => {
  const homes = [home('a', ONE), home('b', TWO)];
  const looks = homes.flatMap((each) => looksOf(each, [0, 1])).map((use) => ({ ...use, hash: null }));

  assert.deepEqual(joined(homes, looks), NOTHING);
});

test('pictures used in several districts or by several homes of one site prove nothing', () => {
  const homes = [home('a', ONE), home('b', TWO)];
  const elsewhere = home('c', THREE, { district: 'Otro Inventado' });
  const neighbour = home('n', ONE, { areaM2: 90 });

  for (const other of [elsewhere, neighbour]) {
    const all = [...homes, other];
    assert.deepEqual(joined(all, all.flatMap((each) => looksOf(each, [0, 1]))), NOTHING, other.homeId);
  }
  const all = [...homes, elsewhere];
  assert.equal(plan(all, all.flatMap((each) => looksOf(each, [0, 1]))).report.rent.picturesInSeveralDistricts, 2);
});

test('a contradiction or a pair kept apart is never joined', () => {
  const different = [home('a', ONE), home('b', TWO, { bathrooms: 2 })];
  const looks = (homes: MatchHome[]) => homes.flatMap((each) => looksOf(each, [0, 1, 2]));

  assert.deepEqual(joined(different, looks(different)), NOTHING);
  assert.equal(plan(different, looks(different)).report.rent.rules['same-picture'].contradictions.pairs, 1);

  const homes = [home('a', ONE), home('b', TWO)];
  assert.deepEqual(joined(homes, looks(homes), [{ homeA: 'a', homeB: 'b' }]), NOTHING);
});

test('near-miss takes three pictures and one small difference', () => {
  const nearMiss = (changes: Partial<MatchHome>, pictures = [0, 1, 2]) => {
    const homes = [home('a', ONE), home('b', TWO, changes)];
    return joined(homes, homes.flatMap((each) => looksOf(each, pictures)))['near-miss'];
  };
  const rent = (amount: number, currency = 'PEN') => ({ price: { amount, currency } }) as Partial<MatchHome>;

  assert.deepEqual(nearMiss(rent(2100)), ['a+b']);
  assert.deepEqual(nearMiss({ areaM2: null }), ['a+b']);
  assert.deepEqual(nearMiss(rent(2100), [0, 1]), []);
  assert.deepEqual(nearMiss(rent(2101)), []);
  assert.deepEqual(nearMiss(rent(2100, 'USD')), []);
  assert.deepEqual(nearMiss({ ...rent(2100), areaM2: null }), []);
  assert.deepEqual(nearMiss({ areaM2: null, district: null }), []);
  assert.deepEqual(nearMiss({}), []);
});

test('same-site joins a home that one site lists twice, unless another home with its pictures states other facts', () => {
  const homes = [home('a', ONE), home('b', ONE)];
  const looks = (all: MatchHome[]) => all.flatMap((each) => looksOf(each, [0, 1, 2]));

  assert.deepEqual(joined(homes, looks(homes)), { ...NOTHING, 'same-site': ['a+b'] });
  assert.deepEqual(joined(homes, homes.flatMap((each) => looksOf(each, [0, 1]))), NOTHING);

  const all = [...homes, home('c', ONE, { areaM2: 90 })];
  assert.deepEqual(joined(all, looks(all)), NOTHING);
});

test('two possible partners on one site leave the home out', () => {
  const homes = [home('a', ONE), home('b', TWO), home('c', TWO)];
  const looks = [...looksOf(homes[0], [0, 1, 2, 3]), ...looksOf(homes[1], [0, 1]), ...looksOf(homes[2], [2, 3])];

  const { join, report } = plan(homes, looks);

  assert.deepEqual(join['same-picture'], []);
  assert.equal(report.rent.rules['same-picture'].severalPartners, 2);
});

test('pairs that same-file joins already are not reported again', () => {
  const homes = [home('a', ONE), home('b', TWO)];
  const pictures = homes.map(({ homeId, operation, adverts: [{ site }] }) => ({ homeId, offer: operation, site, host: 'shared.example.test', key: 'p' }));
  const looks = homes.flatMap((each) => looksOf(each, [0, 1]));

  const { join, report } = planByLook({ homes, pictures, keptApart: [] }, looks);

  assert.deepEqual(join['same-picture'], []);
  assert.equal(report.rent.rules['same-picture'].proven, 1);
  assert.equal(report.rent.rules['same-picture'].provenOnlyByLook, 0);
});

test('contradictions are counted apart for the pairs that only the look proves', () => {
  const byFile = [home('a', ONE), home('b', TWO)];
  const byLook = [home('c', ONE), home('d', TWO, { bathrooms: 2 })];
  const pictures = byFile.flatMap(({ homeId, operation, adverts: [{ site }] }) =>
    ['p', 'q'].map((key) => ({ homeId, offer: operation, site, host: 'shared.example.test', key })),
  );

  const { report } = planByLook(
    { homes: [...byFile, ...byLook], pictures, keptApart: [] },
    byLook.flatMap((each) => looksOf(each, [0, 1])),
  );

  const { proven, contradictions, provenOnlyByLook, contradictionsOnlyByLook } = report.rent.rules['same-picture'];
  assert.deepEqual([proven, contradictions.pairs], [2, 1]);
  assert.deepEqual([provenOnlyByLook, contradictionsOnlyByLook.pairs], [1, 1]);
});

test('two pictures too far apart are not the same one because a third looks like both', () => {
  const homes = [home('a', ONE), home('b', TWO), home('c', THREE)];
  const chained = homes.slice(0, 2).flatMap((each, index) => looksOf(each, [0, 1], index * 12));
  assert.deepEqual(joined(homes, chained), NOTHING);

  const between = looksOf(homes[2], [0, 1], 6);
  assert.deepEqual(joined(homes, [...chained, ...between])['same-picture'], ['a+c', 'b+c']);
});

test('measures how far pictures are for known pairs and for homes in different districts', () => {
  const known = [home('a', ONE), home('b', TWO)];
  const far = home('c', THREE, { district: 'Otro Inventado' });
  const shared = known.map(({ homeId, operation, adverts: [{ site }] }) => ({ homeId, offer: operation, site, host: 'shared.example.test', key: 'p' }));
  const hash = (bits: number) => ({ phash: withBitsChanged(PICTURES[0], bits), dhash: PICTURES[0] });
  const looks: LookUse[] = [{ ...shared[0], hash: hash(0) }, { ...shared[1], hash: hash(2) }, ...looksOf(far, [0], 9)];

  const { knownPictures, differentDistricts } = planByLook({ homes: [...known, far], pictures: shared, keptApart: [] }, looks).measures;

  assert.deepEqual(knownPictures, { compared: 1, within: [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] });
  assert.deepEqual(differentDistricts, { compared: 2, within: [0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 2] });
});

test('counts the hashed pictures on both sides of homes with equal facts, per pair of sites', () => {
  const homes = [home('a', ONE), home('b', TWO), home('c', TWO, { areaM2: 90 })];
  const looks = [...looksOf(homes[0], [0, 1, 2]), ...looksOf(homes[1], [0, 1]), ...looksOf(homes[2], [3])];

  assert.deepEqual(plan(homes, looks).measures.picturesOnBothSides, [
    { offer: 'rent', site: ONE, otherSite: TWO, homes: 1, withAtLeast: [1, 1, 0] },
    { offer: 'rent', site: TWO, otherSite: ONE, homes: 1, withAtLeast: [1, 1, 0] },
  ]);
});
