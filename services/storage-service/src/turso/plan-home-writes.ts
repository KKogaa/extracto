import { isDeepStrictEqual } from 'node:util';
import { contradicts, findHome } from '../services/home-matcher';
import { isRoomLike } from '../services/listing-normalizer';
import type { RealEstateListing } from '../types/real-estate.types';

export type OfferFacts = Omit<RealEstateListing, 'listingId' | 'domain' | 'url' | 'cardOnly'>;
type Price = NonNullable<RealEstateListing['price']>;
type ListingId = Pick<RealEstateListing, 'domain' | 'listingId'>;
type OfferId = ListingId & Pick<RealEstateListing, 'operation'>;

interface Sighting {
  active: boolean;
  delistedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface HomeLink extends ListingId, Sighting {
  storedId: string;
  url: string;
  price: Price | null;
}

type LinkRow = Pick<HomeLink, 'domain' | 'storedId'>;
type LinkOrigin = Pick<HomeLink, 'storedId' | 'firstSeenAt'>;

export interface PricePoint extends Price {
  observedAt: string;
}

export interface Home extends OfferFacts, Sighting {
  homeId: string;
  links: HomeLink[];
  lastPrice: PricePoint | null;
}

export interface HomePage {
  listings: RealEstateListing[];
  homes: Home[];
  observedAt: string;
  newHomeId: () => string;
}

export type InHome<Row> = Row & Pick<Home, 'homeId'>;

export interface HomeWrites {
  newHomes: Home[];
  changedHomes: Home[];
  newLinks: InHome<HomeLink>[];
  changedLinks: InHome<HomeLink>[];
  newPrices: InHome<PricePoint>[];
}

export interface HomeCorrections extends HomeWrites {
  changedPrices: InHome<PricePoint>[];
  removedPrices: Pick<InHome<PricePoint>, 'homeId' | 'observedAt'>[];
}

export function planHomeWrites({ listings, homes, observedAt, newHomeId }: HomePage): HomeWrites {
  const current = new Map(homes.map((home) => [home.homeId, home]));

  for (const listing of listings) {
    const changed = placeListing(listing, [...current.values()], observedAt, newHomeId);
    changed.forEach((home) => current.set(home.homeId, home));
  }

  return compare(homes, [...current.values()]);
}

export function planHomeCorrections({ listings, homes, observedAt, newHomeId }: HomePage): HomeCorrections {
  const current = new Map(homes.map((home) => [home.homeId, home]));

  for (const listing of listings) {
    const changed = correctListing(listing, [...current.values()], observedAt, newHomeId);
    changed.forEach((home) => current.set(home.homeId, home));
  }

  return compareCorrections(homes, [...current.values()]);
}

function placeListing(
  listing: RealEstateListing,
  homes: Home[],
  observedAt: string,
  newHomeId: () => string,
): Home[] {
  const home = homeOffering(listing, homes);
  const known = home?.links.find((link) => isSameListing(link, listing));
  if (known && known.lastSeenAt >= observedAt) return [];

  const origin = known ?? newOrigin(listing, homes, observedAt);
  const sighted = listing.cardOnly ? addToStored(listing, home, known) : listing;
  if (home && !mustLeave(home, sighted)) return [collect(home, sighted, origin, observedAt)];

  const match = findHome(sighted, homes) ?? emptyHome(newHomeId(), sighted, observedAt);
  const joined = collect(match, sighted, origin, observedAt);
  return home ? [{ ...home, links: linksWithout(home, listing) }, joined] : [joined];
}

function correctListing(
  listing: RealEstateListing,
  homes: Home[],
  observedAt: string,
  newHomeId: () => string,
): Home[] {
  const home = homeOffering(listing, homes);
  const known = home?.links.find((link) => isSameListing(link, listing));
  if (!home || !known) {
    const origin = newOrigin(listing, homes, observedAt);
    return [collect(emptyHome(newHomeId(), listing, observedAt), listing, origin, observedAt)];
  }
  if (known.lastSeenAt !== observedAt) return [];

  const sighted = listing.cardOnly ? addToStored(listing, home, known) : listing;
  const updatedLink: HomeLink = { ...known, url: sighted.url, price: sighted.price };
  const others = linksWithout(home, listing);
  const activeOthers = others.filter((other) => other.active);
  const linkChanged = known.url !== updatedLink.url || !sameExactPrice(known.price, updatedLink.price);

  if (!known.active && activeOthers.length > 0) {
    return linkChanged ? [{ ...home, links: [...others, updatedLink] }] : [];
  }

  const pool = (known.active ? [...activeOthers, updatedLink] : [...others, updatedLink]).sort(bySeen);
  const leads = pool[0] === updatedLink;
  const nextHomeFacts: OfferFacts = {
    ...nextFacts(home, factsOf(sighted), { leads, shared: pool.length > 1, cardOnly: sighted.cardOnly }),
    addressKey: home.addressKey,
  };
  const nextHomePrice = pool.find((other) => other.price)?.price ?? null;
  const nextLastPrice = leads ? correctedPrice(home.lastPrice, nextHomePrice, observedAt) : home.lastPrice;
  const factsChanged = !isDeepStrictEqual(homeFactsOf(home), { ...nextHomeFacts, price: nextHomePrice });
  const lastPriceChanged = nextLastPrice !== home.lastPrice;

  if (!linkChanged && !factsChanged && !lastPriceChanged) return [];
  return [
    {
      ...home,
      ...nextHomeFacts,
      price: nextHomePrice,
      links: linkChanged ? [...others, updatedLink] : home.links,
      lastPrice: nextLastPrice,
    },
  ];
}

function homeOffering(offer: OfferId, homes: Home[]): Home | undefined {
  return homes.find(
    ({ operation, links }) => operation === offer.operation && links.some((link) => isSameListing(link, offer)),
  );
}

function newOrigin({ domain, listingId, operation }: OfferId, homes: Home[], firstSeenAt: string): LinkOrigin {
  const isTaken = homes.some(({ links }) => links.some((link) => isSameRow(link, { domain, storedId: listingId })));
  return { storedId: isTaken ? `${operation}:${listingId}` : listingId, firstSeenAt };
}

function addToStored(card: RealEstateListing, home?: Home, known?: HomeLink): RealEstateListing {
  const price = card.price ?? known?.price ?? null;
  if (!home || !statesRental(home)) return { ...card, price };

  const { rentalUnit, roommateOption, rentalEvidence, propertyType } = home;
  const bedrooms = home.bedrooms ?? (card.rentalUnit === rentalUnit ? card.bedrooms : null);
  return { ...card, price, rentalUnit, roommateOption, rentalEvidence, propertyType, bedrooms };
}

function mustLeave(home: Home, listing: RealEstateListing): boolean {
  const others = linksWithout(home, listing).filter(({ active }) => active);
  return others.length > 0 && (contradicts(listing, home) || others.some(({ domain }) => domain === listing.domain));
}

function emptyHome(homeId: string, listing: RealEstateListing, observedAt: string): Home {
  return {
    ...factsOf(listing),
    homeId,
    links: [],
    lastPrice: null,
    active: true,
    delistedAt: null,
    firstSeenAt: observedAt,
    lastSeenAt: observedAt,
  };
}

function collect(
  home: Home,
  listing: RealEstateListing,
  { storedId, firstSeenAt }: LinkOrigin,
  observedAt: string,
): Home {
  const { domain, listingId, url, price } = listing;
  const seen = { active: true, delistedAt: null, lastSeenAt: observedAt };
  const link: HomeLink = { domain, listingId, storedId, url, price, firstSeenAt, ...seen };
  const others = linksWithout(home, listing);
  const active = [...others.filter((other) => other.active), link].sort(bySeen);
  const leads = active[0] === link;

  return {
    ...home,
    ...nextFacts(home, factsOf(listing), { leads, shared: active.length > 1, cardOnly: listing.cardOnly }),
    price: active.find((other) => other.price)?.price ?? null,
    ...seen,
    links: [...others, link],
    lastPrice: leads ? nextPrice(home.lastPrice, price, observedAt) : home.lastPrice,
    firstSeenAt: observedAt < home.firstSeenAt ? observedAt : home.firstSeenAt,
    lastSeenAt: observedAt > home.lastSeenAt ? observedAt : home.lastSeenAt,
  };
}

function nextFacts(
  home: Home,
  stated: OfferFacts,
  { leads, shared, cardOnly }: { leads: boolean; shared: boolean; cardOnly?: true },
): OfferFacts {
  if (!shared && !cardOnly) return { ...stated, address: stated.address ?? home.address };
  const [preferred, other] = leads ? [stated, home] : [home, stated];
  const facts = fillMissing(preferred, other);
  if (!isRoomLike(facts)) return facts;
  return { ...facts, bedrooms: null, bathrooms: null, areaM2: roomArea(preferred) ?? roomArea(other) };
}

function roomArea(facts: OfferFacts): number | null {
  return isRoomLike(facts) ? facts.areaM2 : null;
}

function fillMissing(preferred: OfferFacts, other: OfferFacts): OfferFacts {
  const stated: Partial<OfferFacts> = Object.fromEntries(
    Object.entries(preferred).filter(([, value]) => value !== null),
  );
  const { rentalUnit, roommateOption, rentalEvidence } = statesRental(preferred) ? preferred : other;
  const { billsIncluded, billsCovered, billsCoveredBy } = preferred.billsIncluded ? preferred : other;
  return {
    ...other,
    ...stated,
    propertyType: preferred.propertyType === 'other' ? other.propertyType : preferred.propertyType,
    rentalUnit,
    roommateOption,
    rentalEvidence,
    billsIncluded,
    billsCovered,
    billsCoveredBy,
  };
}

function statesRental({ rentalUnit, roommateOption }: OfferFacts): boolean {
  return rentalUnit !== 'unknown' || roommateOption !== null;
}

function nextPrice(last: PricePoint | null, price: Price | null, observedAt: string): PricePoint | null {
  if (!price) return last;
  if (last && (last.observedAt >= observedAt || isSamePrice(last, price))) return last;
  return { ...price, observedAt };
}

function correctedPrice(last: PricePoint | null, price: Price | null, observedAt: string): PricePoint | null {
  if (!last) return price && { ...price, observedAt };
  if (last.observedAt > observedAt) return last;
  if (!price) return last.observedAt === observedAt ? null : last;
  if (sameExactPrice(last, price)) return last;
  return { ...price, observedAt: last.observedAt };
}

function sameExactPrice(a: Price | null, b: Price | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.amount === b.amount && a.currency === b.currency && a.usdAmount === b.usdAmount;
}

function isSamePrice(a: Price, b: Price): boolean {
  if (a.usdAmount !== null && b.usdAmount !== null) return a.usdAmount === b.usdAmount;
  return a.amount === b.amount && a.currency === b.currency;
}

function bySeen(a: HomeLink, b: HomeLink): number {
  return `${a.firstSeenAt} ${a.domain}` < `${b.firstSeenAt} ${b.domain}` ? -1 : 1;
}

function linksWithout({ links }: Home, listing: ListingId): HomeLink[] {
  return links.filter((link) => !isSameListing(link, listing));
}

function isSameListing(a: ListingId, b: ListingId): boolean {
  return a.domain === b.domain && a.listingId === b.listingId;
}

function isSameRow(a: LinkRow, b: LinkRow): boolean {
  return a.domain === b.domain && a.storedId === b.storedId;
}

function factsOf({ listingId, domain, url, cardOnly, ...facts }: RealEstateListing): OfferFacts {
  return facts;
}

function homeFactsOf({ homeId, links, lastPrice, active, delistedAt, firstSeenAt, lastSeenAt, ...facts }: Home): OfferFacts {
  return facts;
}

function compare(before: Home[], after: Home[]): HomeWrites {
  const storedHomes = new Map(before.map((home) => [home.homeId, home]));
  const storedLinks = before.flatMap(({ links }) => links);
  const changed = after.filter((home) => home !== storedHomes.get(home.homeId));
  const links = changed
    .flatMap(({ homeId, links }) => links.map((link) => ({ homeId, link })))
    .filter(({ link }) => !storedLinks.includes(link))
    .map(({ homeId, link }) => ({ ...link, homeId }));
  const isStored = (link: HomeLink) => storedLinks.some((stored) => isSameRow(stored, link));

  return {
    newHomes: changed.filter(({ homeId }) => !storedHomes.has(homeId)),
    changedHomes: changed.filter(({ homeId }) => storedHomes.has(homeId)),
    newLinks: links.filter((link) => !isStored(link)),
    changedLinks: links.filter(isStored),
    newPrices: changed.flatMap(({ homeId, lastPrice }) =>
      lastPrice && lastPrice !== storedHomes.get(homeId)?.lastPrice ? [{ ...lastPrice, homeId }] : [],
    ),
  };
}

function compareCorrections(before: Home[], after: Home[]): HomeCorrections {
  const storedHomes = new Map(before.map((home) => [home.homeId, home]));
  const base = compare(before, after);
  const newPrices: InHome<PricePoint>[] = [];
  const changedPrices: InHome<PricePoint>[] = [];
  const removedPrices: Pick<InHome<PricePoint>, 'homeId' | 'observedAt'>[] = [];

  for (const home of base.newHomes) {
    if (home.lastPrice) newPrices.push({ ...home.lastPrice, homeId: home.homeId });
  }
  for (const home of base.changedHomes) {
    const prev = storedHomes.get(home.homeId);
    if (!prev || home.lastPrice === prev.lastPrice) continue;
    if (!prev.lastPrice && home.lastPrice) {
      newPrices.push({ ...home.lastPrice, homeId: home.homeId });
    } else if (prev.lastPrice && !home.lastPrice) {
      removedPrices.push({ homeId: home.homeId, observedAt: prev.lastPrice.observedAt });
    } else if (home.lastPrice) {
      changedPrices.push({ ...home.lastPrice, homeId: home.homeId });
    }
  }

  return {
    ...base,
    changedHomes: base.changedHomes.filter((home) => {
      const prev = storedHomes.get(home.homeId);
      return prev !== undefined && !isDeepStrictEqual(homeFactsOf(prev), homeFactsOf(home));
    }),
    newPrices,
    changedPrices,
    removedPrices,
  };
}
