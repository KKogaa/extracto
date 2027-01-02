import type { Money, RealEstateListing } from '../types/real-estate.types';
import { contradictingFacts, type ComparedFact } from './home-matcher';

export const MATCH_RULES = ['same-file'] as const;
export const MATCH_OFFERS = ['rent', 'sale'] as const;
export const MATCH_MODES = ['off', 'report', 'apply'] as const;

export type MatchRule = (typeof MATCH_RULES)[number];
export type MatchOffer = (typeof MATCH_OFFERS)[number];
export type MatchMode = (typeof MATCH_MODES)[number];
export type MatchFact = ComparedFact | 'district';

export interface MatchHome extends Pick<RealEstateListing, MatchFact> {
  homeId: string;
  operation: MatchOffer;
  price: Money | null;
  firstSeenAt: string;
  adverts: { site: string; url: string }[];
}

export interface PictureUse {
  homeId: string;
  offer: MatchOffer;
  site: string;
  host: string;
  key: string;
}

export interface Pair {
  homeA: string;
  homeB: string;
}

export interface Join extends Pair {
  rule: MatchRule;
  pictures: number;
}

export interface PairCounts {
  pairs: number;
  equalFacts: number;
}

export interface Contradictions {
  pairs: number;
  facts: Map<MatchFact, number>;
}

export interface OfferReport {
  homes: number;
  picturesSharedInOneSite: number;
  sameName: PairCounts;
  sameFile: PairCounts;
  contradictions: Contradictions;
  contradictionsWithEqualFacts: Contradictions;
  differentPrice: number;
  severalPartners: number;
  groupDisagrees: number;
  joins: number;
  joinsBySites: Map<string, number>;
  repeats: number;
}

export type MatchReport = Record<MatchOffer, OfferReport>;

export interface MatchPlan {
  join: Join[];
  separate: Pair[];
  shownAs: Map<string, string>;
  report: MatchReport;
}

interface SharedPair extends Pair {
  homes: [MatchHome, MatchHome];
  pictures: number;
}

interface PictureHomes {
  offer: MatchOffer;
  usersBySite: Map<string, Set<string>>;
  compared: Set<MatchHome>;
}

type HomesById = ReadonlyMap<string, MatchHome>;

const FILE_NAME = ({ key }: PictureUse) => key;
const FILE_ON_HOST = ({ host, key }: PictureUse) => `${host} ${key}`;

export function planMatches(
  homes: MatchHome[],
  pictures: PictureUse[],
  joins: Join[],
  keptApart: Pair[],
  rules: readonly MatchRule[],
): MatchPlan {
  const homesById: HomesById = new Map(homes.map((home) => [home.homeId, home]));
  const files = homesOfPictures(pictures, homesById, FILE_ON_HOST);
  const sameFile = pairsSharing(files);
  const sameName = withoutRepeats([...pairsSharing(homesOfPictures(pictures, homesById, FILE_NAME)), ...sameFile]);

  const apart = new Set(keptApart.map(pairKey));
  const partners = rules.includes('same-file')
    ? sameFile.filter((pair) => !apart.has(pairKey(pair)) && contradictions(...pair.homes).length === 0)
    : [];
  const possible = partners.filter(haveEqualFacts);
  const onlyPartners = withOnePartner(partners).filter(haveEqualFacts);

  const groups = new HomeGroups(homes, apart);
  const separate = [...joins].sort(strongestFirst).filter((pair) => !groups.keep(pair));

  const storedKeys = new Set(joins.map(pairKey));
  const fresh = onlyPartners.filter((pair) => !storedKeys.has(pairKey(pair))).sort(strongestFirst);
  const joined = fresh.filter((pair) => groups.add(pair));
  const shownAs = groups.shownAs();

  const reportOn = (offer: MatchOffer): OfferReport => {
    const active = homes.filter(({ operation, adverts }) => operation === offer && adverts.length > 0);
    const ofOffer = (pairs: SharedPair[]) => pairs.filter(({ homes: [home] }) => home.operation === offer);
    const sharing = ofOffer(sameFile);
    const offerJoins = ofOffer(joined);
    return {
      homes: active.length,
      picturesSharedInOneSite: files.filter((picture) => picture.offer === offer && !isUsable(picture)).length,
      sameName: countPairs(ofOffer(sameName)),
      sameFile: countPairs(sharing),
      contradictions: countContradictions(sharing),
      contradictionsWithEqualFacts: countContradictions(sharing.filter(haveEqualFacts)),
      differentPrice: sharing.filter(haveDifferentPrice).length,
      severalPartners: ofOffer(possible).length - ofOffer(onlyPartners).length,
      groupDisagrees: ofOffer(fresh).length - offerJoins.length,
      joins: offerJoins.length,
      joinsBySites: countEach(offerJoins.map(sitesOfPair)),
      repeats: active.length - new Set(active.map(({ homeId }) => shownAs.get(homeId) ?? homeId)).size,
    };
  };

  return {
    join: joined.map(({ homeA, homeB, pictures: count }) => ({ homeA, homeB, rule: 'same-file', pictures: count })),
    separate: separate.map(({ homeA, homeB }) => ({ homeA, homeB })),
    shownAs,
    report: { rent: reportOn('rent'), sale: reportOn('sale') },
  };
}

class HomeGroups {
  private readonly groups: Map<string, MatchHome[]>;

  constructor(
    homes: MatchHome[],
    private readonly keptApart: ReadonlySet<string>,
  ) {
    this.groups = new Map(homes.map((home) => [home.homeId, [home]]));
  }

  keep(pair: Pair): boolean {
    return this.unite(pair, (a, b) => this.canBeOneHome(a, b));
  }

  add(pair: Pair): boolean {
    return this.unite(pair, (a, b) => this.canBeOneHome(a, b) && !haveCommonSite(a, b));
  }

  shownAs(): Map<string, string> {
    const codes = new Map<string, string>();
    for (const [homeId, group] of this.groups) {
      const code = group.reduce(firstSeen).homeId;
      if (code !== homeId) codes.set(homeId, code);
    }
    return codes;
  }

  private unite({ homeA, homeB }: Pair, agree: (a: MatchHome, b: MatchHome) => boolean): boolean {
    const some = this.groups.get(homeA);
    const others = this.groups.get(homeB);
    if (!some || !others) return false;
    if (some === others) return true;
    if (!some.every((a) => others.every((b) => agree(a, b)))) return false;

    const united = [...some, ...others];
    united.forEach(({ homeId }) => this.groups.set(homeId, united));
    return true;
  }

  private canBeOneHome(a: MatchHome, b: MatchHome): boolean {
    return contradictions(a, b).length === 0 && !this.keptApart.has(pairKey(pairOf(a, b)));
  }
}

function homesOfPictures(
  pictures: PictureUse[],
  homesById: HomesById,
  identityOf: (use: PictureUse) => string,
): PictureHomes[] {
  const found = new Map<string, PictureHomes>();
  for (const use of pictures) {
    const id = `${use.offer} ${identityOf(use)}`;
    const picture = found.get(id) ?? { offer: use.offer, usersBySite: new Map(), compared: new Set() };
    picture.usersBySite.set(use.site, (picture.usersBySite.get(use.site) ?? new Set()).add(use.homeId));
    const home = homesById.get(use.homeId);
    if (home) picture.compared.add(home);
    found.set(id, picture);
  }
  return [...found.values()];
}

function pairsSharing(pictures: PictureHomes[]): SharedPair[] {
  const pairs = new Map<string, SharedPair>();
  for (const homes of pictures.filter(isUsable).flatMap(pairsOfPicture)) {
    const pair = pairOf(...homes);
    const key = pairKey(pair);
    pairs.set(key, { ...pair, homes, pictures: (pairs.get(key)?.pictures ?? 0) + 1 });
  }
  return [...pairs.values()];
}

function withoutRepeats(pairs: SharedPair[]): SharedPair[] {
  return [...new Map(pairs.map((pair) => [pairKey(pair), pair])).values()];
}

function pairsOfPicture({ compared }: PictureHomes): [MatchHome, MatchHome][] {
  const homes = [...compared];
  return homes.flatMap((a, index) =>
    homes
      .slice(index + 1)
      .filter((b) => !haveCommonSite(a, b))
      .map((b): [MatchHome, MatchHome] => [a, b]),
  );
}

function isUsable({ usersBySite }: PictureHomes): boolean {
  return [...usersBySite.values()].every((users) => users.size === 1);
}

function withOnePartner(pairs: SharedPair[]): SharedPair[] {
  const partners = countEach(pairs.flatMap(partnerPlaces));
  return pairs.filter((pair) => partnerPlaces(pair).every((place) => partners.get(place) === 1));
}

function partnerPlaces({ homes: [a, b] }: SharedPair): string[] {
  return [...sitesOf(b).map((site) => `${a.homeId} ${site}`), ...sitesOf(a).map((site) => `${b.homeId} ${site}`)];
}

function haveEqualFacts({ homes: [a, b] }: SharedPair): boolean {
  const others = neededFacts(b);
  return neededFacts(a).every((fact, index) => fact != null && fact === others[index]);
}

function neededFacts({ district, bedrooms, areaM2, price }: MatchHome) {
  return [district, bedrooms, areaM2, price?.amount, price?.currency];
}

function haveDifferentPrice({ homes: [{ price: a }, { price: b }] }: SharedPair): boolean {
  return a !== null && b !== null && (a.amount !== b.amount || a.currency !== b.currency);
}

function contradictions(a: MatchHome, b: MatchHome): MatchFact[] {
  const isOtherDistrict = a.district !== null && b.district !== null && a.district !== b.district;
  return [...(isOtherDistrict ? (['district'] as const) : []), ...contradictingFacts(a, b)];
}

function haveCommonSite(a: MatchHome, b: MatchHome): boolean {
  return a.adverts.some(({ site }) => b.adverts.some((other) => other.site === site));
}

function sitesOf({ adverts }: MatchHome): string[] {
  return [...new Set(adverts.map(({ site }) => site))].sort();
}

function sitesOfPair({ homes }: SharedPair): string {
  return homes.flatMap(sitesOf).sort().join(' + ');
}

function countPairs(pairs: SharedPair[]): PairCounts {
  return { pairs: pairs.length, equalFacts: pairs.filter(haveEqualFacts).length };
}

function countContradictions(pairs: SharedPair[]): Contradictions {
  const found = pairs.map(({ homes }) => contradictions(...homes)).filter((facts) => facts.length > 0);
  return { pairs: found.length, facts: countEach(found.flat()) };
}

function countEach<Value>(values: Value[]): Map<Value, number> {
  const counts = new Map<Value, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function firstSeen(a: MatchHome, b: MatchHome): MatchHome {
  if (a.firstSeenAt !== b.firstSeenAt) return a.firstSeenAt < b.firstSeenAt ? a : b;
  return a.homeId < b.homeId ? a : b;
}

function strongestFirst(a: Pair & { pictures: number }, b: Pair & { pictures: number }): number {
  return b.pictures - a.pictures || (pairKey(a) < pairKey(b) ? -1 : 1);
}

function pairOf({ homeId: one }: MatchHome, { homeId: other }: MatchHome): Pair {
  return one < other ? { homeA: one, homeB: other } : { homeA: other, homeB: one };
}

function pairKey({ homeA, homeB }: Pair): string {
  return `${homeA} ${homeB}`;
}
