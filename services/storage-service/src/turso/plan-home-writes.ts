import { contradicts, findHome } from '../services/home-matcher';
import { isRoomLike } from '../services/listing-normalizer';
import type { RealEstateListing } from '../types/real-estate.types';

export type OfferFacts = Omit<RealEstateListing, 'listingId' | 'domain' | 'url' | 'cardOnly'>;
type Price = NonNullable<RealEstateListing['price']>;
type ListingId = Pick<RealEstateListing, 'domain' | 'listingId'>;

interface Sighting {
  active: boolean;
  delistedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface HomeLink extends ListingId, Sighting {
  url: string;
  price: Price | null;
}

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

export function planHomeWrites({ listings, homes, observedAt, newHomeId }: HomePage): HomeWrites {
  const current = new Map(homes.map((home) => [home.homeId, home]));

  for (const listing of listings) {
    const changed = placeListing(listing, [...current.values()], observedAt, newHomeId);
    changed.forEach((home) => current.set(home.homeId, home));
  }

  return compare(homes, [...current.values()]);
}

function placeListing(
  listing: RealEstateListing,
  homes: Home[],
  observedAt: string,
  newHomeId: () => string,
): Home[] {
  const home = homes.find(({ links }) => links.some((link) => isSameListing(link, listing)));
  const known = home?.links.find((link) => isSameListing(link, listing));
  if (known && known.lastSeenAt >= observedAt) return [];

  const firstSeenAt = known?.firstSeenAt ?? observedAt;
  const sighted = listing.cardOnly ? addToStored(listing, home, known) : listing;
  if (home && !mustLeave(home, sighted)) return [collect(home, sighted, firstSeenAt, observedAt)];

  const match = findHome(sighted, homes) ?? emptyHome(newHomeId(), sighted, observedAt);
  const joined = collect(match, sighted, firstSeenAt, observedAt);
  return home ? [{ ...home, links: linksWithout(home, listing) }, joined] : [joined];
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

function collect(home: Home, listing: RealEstateListing, firstSeenAt: string, observedAt: string): Home {
  const { domain, listingId, url, price } = listing;
  const seen = { active: true, delistedAt: null, lastSeenAt: observedAt };
  const link: HomeLink = { domain, listingId, url, price, firstSeenAt, ...seen };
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
  if (!shared && !cardOnly) return stated;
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
    operation: preferred.operation === 'other' ? other.operation : preferred.operation,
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

function factsOf({ listingId, domain, url, cardOnly, ...facts }: RealEstateListing): OfferFacts {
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
  const isStored = (link: HomeLink) => storedLinks.some((stored) => isSameListing(stored, link));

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
