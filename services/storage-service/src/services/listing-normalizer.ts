import type { ListingGallery, PhotoCandidate } from '../types/listing-photos.types';
import type { ListingCandidate, ListingKey, Money, RealEstateListing } from '../types/real-estate.types';
import type { Rejection } from '../types/rejection.types';
import { addressKey } from './address-key';
import { detectRental, type AdvertText } from './roommate-detector';

export type RejectionReason = 'no stable id' | 'no link of its own' | 'no price, area or bedrooms';
type RoomFacts = RealEstateListing & { roomAreaM2: number | null };
type AddressFacts = RoomFacts & { rawAddress: string | null };
type ListingFacts = AddressFacts & AdvertText & { rentalStated: boolean };
type ReadCard = { facts: ListingFacts; photos: PhotoCandidate[] };
type SharedArea = NonNullable<RealEstateListing['sharedAreas']>[number];
type Bill = NonNullable<RealEstateListing['billsCovered']>[number];
export type Options<T extends string> = Record<T, true>;

const CURRENCIES: Options<NonNullable<Money['currency']>> = { PEN: true, USD: true };
const OPERATIONS: Options<RealEstateListing['operation']> = {
  rent: true,
  sale: true,
  vacation_rental: true,
  other: true,
};
const PROPERTY_TYPES: Options<RealEstateListing['propertyType']> = {
  apartment: true,
  house: true,
  condo: true,
  land: true,
  commercial: true,
  office: true,
  other: true,
};
const RENTAL_UNITS: Options<RealEstateListing['rentalUnit']> = {
  whole_home: true,
  private_room: true,
  shared_room: true,
  unknown: true,
};
const EVIDENCE_SOURCES: Options<NonNullable<RealEstateListing['rentalEvidence']>['source']> = {
  category: true,
  words: true,
};
const BATHROOM_TYPES: Options<NonNullable<RealEstateListing['bathroomType']>> = { private: true, shared: true };
const BILLS: Options<NonNullable<RealEstateListing['billsIncluded']>> = { all: true, some: true, none: true };
const COVERED_BILLS: Options<Bill> = { water: true, electricity: true, gas: true, internet: true };
const BILL_PAYERS: Options<NonNullable<RealEstateListing['billsCoveredBy']>> = { rent: true, maintenance: true };
const SHARED_AREAS: Options<SharedArea> = {
  kitchen: true,
  living_room: true,
  dining_room: true,
  laundry: true,
  terrace: true,
  patio: true,
};
const SALE_CONDITIONS: Options<NonNullable<RealEstateListing['saleCondition']>> = { new: true, resale: true };

export const MAX_DISTRICT_LENGTH = 60;
const MAX_SHORT_TEXT_LENGTH = 40;
const MAX_ADDRESS_LENGTH = 300;
const CONTACT_DIGITS = 6;
const NUMBER_TEXT = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/;
const LINK_OR_EMAIL = /@|:\/\/|www\.|\S\.\p{L}{2,}/iu;
const PHONE_NUMBER = /\p{Nd}(?:[^\p{L}\p{N},]*\p{Nd}){5,}/u;
const APPROX_PEN_PER_USD = 3.7;
const MIN_SALE_PRICE_USD = 10_000;
const MAX_RENT_PRICE_USD = 20_000;
const MIN_SALE_PRICE_PEN = MIN_SALE_PRICE_USD * APPROX_PEN_PER_USD;
const MAX_RENT_PRICE_PEN = MAX_RENT_PRICE_USD * APPROX_PEN_PER_USD;

export function normalizeListings(candidates: ListingCandidate[]): {
  listings: RealEstateListing[];
  rejections: Rejection[];
  unread: ListingKey[];
  galleries: ListingGallery[];
} {
  const rejected = new Map<RejectionReason, number>();
  const read: ReadCard[] = [];

  for (const candidate of candidates) {
    const facts = readFacts(candidate);
    if (typeof facts === 'string') rejected.set(facts, (rejected.get(facts) ?? 0) + 1);
    else read.push({ facts, photos: candidate.photos ?? [] });
  }

  const joined = joinByOffer(read).map(({ facts, photos }) => ({
    listing: applyPriceBounds(applyRoomRule(fillAddressKey(fillRental(facts)))),
    images: photos,
  }));
  const offers = joined.filter(({ listing }) => hasMainFact(listing));
  const unread = joined.filter(({ listing }) => !hasMainFact(listing)).map(({ listing }) => keyOfListing(listing));
  if (unread.length > 0) rejected.set('no price, area or bedrooms', unread.length);

  return {
    listings: offers.map(({ listing }) => listing),
    rejections: [...rejected].map(([reason, count]) => ({ reason, count })),
    unread,
    galleries: offers.map(({ listing, images }) => ({ listing: keyOfListing(listing), images })),
  };
}

export function keyOfListing({ domain, listingId, operation }: RealEstateListing): ListingKey {
  return [domain, listingId, operation];
}

function joinByOffer(cards: ReadCard[]): ReadCard[] {
  const severalOffers = idsWithSeveralOffers(cards.map(({ facts }) => facts));
  const offers = new Map<string, ReadCard>();
  for (const { facts, photos } of cards) {
    const { listingId, operation } = facts;
    const offer = severalOffers.has(listingId) ? `${operation}:${listingId}` : listingId;
    const earlier = offers.get(offer);
    offers.set(offer, {
      facts: earlier ? fillMissing(facts, earlier.facts) : facts,
      photos: photos.length > 0 ? photos : (earlier?.photos ?? []),
    });
  }
  return [...offers.values()];
}

function idsWithSeveralOffers(listings: ListingFacts[]): Set<string> {
  const operations = new Map<string, RealEstateListing['operation']>();
  const several = new Set<string>();
  for (const { listingId, operation } of listings) {
    if (operation === 'other') continue;
    if ((operations.get(listingId) ?? operation) !== operation) several.add(listingId);
    operations.set(listingId, operation);
  }
  return several;
}

function readFacts(candidate: ListingCandidate): ListingFacts | RejectionReason {
  const listingId = readId(candidate.listingId);
  if (listingId === null) return 'no stable id';

  const url = readLink(candidate.url);
  if (url === null) return 'no link of its own';

  const rental = readRental(candidate);

  return {
    listingId,
    domain: readText(candidate.domain) ?? url.hostname.replace(/^www\./, ''),
    url: url.href,
    operation: readOption(OPERATIONS, candidate.operation) ?? 'other',
    propertyType: readOption(PROPERTY_TYPES, candidate.propertyType) ?? 'other',
    price: readPrice(candidate.price),
    maintenance: candidate.maintenance === 'included' ? 'included' : readMoney(candidate.maintenance),
    areaM2: readPositive(candidate.areaM2),
    builtAreaM2: readPositive(candidate.builtAreaM2),
    ageYears: readCount(candidate.ageYears),
    saleCondition: readOption(SALE_CONDITIONS, candidate.saleCondition),
    bedrooms: readCount(candidate.bedrooms),
    bathrooms: readCount(candidate.bathrooms),
    district: readText(candidate.district, MAX_DISTRICT_LENGTH),
    balcony: readYesNo(candidate.balcony),
    parking: readParking(candidate.parking),
    petsAllowed: readYesNo(candidate.petsAllowed),
    furnished: readYesNo(candidate.furnished),
    fridge: readYesNo(candidate.fridge),
    washingMachine: readYesNo(candidate.washingMachine),
    publishedAt: readDate(candidate.publishedAt),
    ...rental,
    bathroomType: readOption(BATHROOM_TYPES, candidate.bathroomType),
    maxOccupants: readPositiveCount(candidate.maxOccupants),
    currentHousemates: readCount(candidate.currentHousemates),
    tenantPreference: readTextWithoutContact(candidate.tenantPreference),
    ...readBills(candidate),
    minimumStayMonths: readPositiveCount(candidate.minimumStayMonths),
    visitorsAllowed: readYesNo(candidate.visitorsAllowed),
    smokingAllowed: readYesNo(candidate.smokingAllowed),
    sharedAreas: readOptions(SHARED_AREAS, candidate.sharedAreas),
    addressKey: null,
    ...(candidate.cardOnly === true && { cardOnly: true }),
    address: readAddress(candidate.address),
    rawAddress: readText(candidate.address),
    roomAreaM2: readPositive(candidate.roomAreaM2),
    rentalStated: readOption(RENTAL_UNITS, candidate.rentalUnit) !== null || rental.roommateOption !== null,
    category: readText(candidate.category),
    title: readText(candidate.title),
    description: typeof candidate.description === 'string' ? candidate.description : null,
  };
}

function fillMissing(later: ListingFacts, earlier: ListingFacts): ListingFacts {
  const stated: Partial<ListingFacts> = Object.fromEntries(
    Object.entries(later).filter(([, value]) => value !== null),
  );
  const { rentalUnit, roommateOption, rentalEvidence } = statesRental(later) ? later : earlier;
  const { billsIncluded, billsCovered, billsCoveredBy } = later.billsIncluded ? later : earlier;
  return {
    ...earlier,
    ...stated,
    operation: later.operation === 'other' ? earlier.operation : later.operation,
    propertyType: later.propertyType === 'other' ? earlier.propertyType : later.propertyType,
    rentalUnit,
    roommateOption,
    rentalEvidence,
    billsIncluded,
    billsCovered,
    billsCoveredBy,
    rentalStated: earlier.rentalStated || later.rentalStated,
    title: [earlier.title, later.title].filter(Boolean).join('\n') || null,
    description: [earlier.description, later.description].filter(Boolean).join('\n'),
  };
}

function statesRental({ rentalUnit, roommateOption }: ListingFacts): boolean {
  return rentalUnit !== 'unknown' || roommateOption !== null;
}

function fillRental({ rentalStated, category, title, description, ...facts }: ListingFacts): AddressFacts {
  if (rentalStated) return facts;
  const text = facts.operation === 'sale' ? { category, title: 'a', description: null } : { category, title, description };
  return { ...facts, ...detectRental(text) };
}

function applyPriceBounds(listing: RealEstateListing): RealEstateListing {
  const { operation, price } = listing;
  if (!price) return listing;
  const belowSaleMin =
    operation === 'sale' &&
    (isBelowSaleMinimum(price) || (price.usdAmount !== null && price.usdAmount < MIN_SALE_PRICE_USD));
  const aboveRentMax =
    operation === 'rent' &&
    ((price.currency === 'USD' ? price.amount > MAX_RENT_PRICE_USD : price.amount > MAX_RENT_PRICE_PEN) ||
      (price.usdAmount !== null && price.usdAmount > MAX_RENT_PRICE_USD));
  return belowSaleMin || aboveRentMax ? { ...listing, price: null } : listing;
}

export function isBelowSaleMinimum({ amount, currency }: Money): boolean {
  return amount < (currency === 'PEN' ? MIN_SALE_PRICE_PEN : MIN_SALE_PRICE_USD);
}

function fillAddressKey({ rawAddress, ...facts }: AddressFacts): RoomFacts {
  return facts.rentalUnit === 'whole_home'
    ? { ...facts, addressKey: addressKey(rawAddress, facts.district) }
    : facts;
}

function applyRoomRule({ roomAreaM2, ...listing }: RoomFacts): RealEstateListing {
  return isRoomLike(listing) ? { ...listing, bedrooms: null, bathrooms: null, areaM2: roomAreaM2 } : listing;
}

function hasMainFact({ cardOnly, price, areaM2, builtAreaM2, bedrooms }: RealEstateListing): boolean {
  return cardOnly === true || price !== null || areaM2 !== null || builtAreaM2 !== null || bedrooms !== null;
}

export function isRoomLike({
  rentalUnit,
  roommateOption,
}: Pick<RealEstateListing, 'rentalUnit' | 'roommateOption'>): boolean {
  if (rentalUnit === 'unknown') return roommateOption === true;
  return rentalUnit !== 'whole_home';
}

function readRental(
  candidate: ListingCandidate,
): Pick<RealEstateListing, 'rentalUnit' | 'roommateOption' | 'rentalEvidence'> {
  const rentalEvidence = readEvidence(candidate.rentalEvidence);
  return {
    rentalUnit: readOption(RENTAL_UNITS, candidate.rentalUnit) ?? 'unknown',
    roommateOption: rentalEvidence && readYesNo(candidate.roommateOption),
    rentalEvidence,
  };
}

function readEvidence(value: unknown): RealEstateListing['rentalEvidence'] {
  if (!isRecord(value)) return null;
  const source = readOption(EVIDENCE_SOURCES, value.source);
  const words = readTextWithoutContact(value.value);
  return source && words ? { source, value: words } : null;
}

function readPrice(value: unknown): RealEstateListing['price'] {
  const money = readMoney(value);
  return money && isRecord(value) ? { ...money, usdAmount: readAmount(value.usdAmount) } : null;
}

export function readMoney(value: unknown): Money | null {
  if (!isRecord(value)) return null;
  const amount = readAmount(value.amount);
  return amount === null ? null : { amount, currency: readOption(CURRENCIES, value.currency) };
}

function readAmount(value: unknown): number | null {
  const [first = null, ...others] = Array.isArray(value) ? value.map(readPositive) : [readPositive(value)];
  return others.every((other) => other === first) ? first : null;
}

function readParking(value: unknown): boolean | null {
  const spaces = readCount(value);
  return spaces === null ? readYesNo(value) : spaces > 0;
}

function readBills(
  candidate: ListingCandidate,
): Pick<RealEstateListing, 'billsIncluded' | 'billsCovered' | 'billsCoveredBy'> {
  const billsIncluded = readOption(BILLS, candidate.billsIncluded);
  if (billsIncluded === null || billsIncluded === 'none') {
    return { billsIncluded, billsCovered: null, billsCoveredBy: null };
  }
  return {
    billsIncluded,
    billsCovered: readOptions(COVERED_BILLS, candidate.billsCovered)?.sort() ?? null,
    billsCoveredBy: readOption(BILL_PAYERS, candidate.billsCoveredBy),
  };
}

function readOptions<T extends string>(options: Options<T>, value: unknown): T[] | null {
  if (!Array.isArray(value)) return null;
  const known = value.map((option) => readOption(options, option)).filter((option) => option !== null);
  return known.length > 0 ? [...new Set(known)] : null;
}

export function readId(value: unknown): string | null {
  return Number.isSafeInteger(value) ? String(value) : readText(value);
}

export function readLink(value: unknown): URL | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const link = new URL(value);
  return ['http:', 'https:'].includes(link.protocol) ? link : null;
}

function readDate(value: unknown): string | null {
  const day = typeof value === 'string' ? value.match(ISO_DATE)?.[1] : undefined;
  if (!day) return null;
  const date = new Date(day);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day) ? day : null;
}

function readAddress(value: unknown): string | null {
  const text = readText(value, MAX_ADDRESS_LENGTH);
  if (text === null || LINK_OR_EMAIL.test(text) || PHONE_NUMBER.test(text)) return null;
  return text;
}

function readTextWithoutContact(value: unknown): string | null {
  const text = readText(value, MAX_SHORT_TEXT_LENGTH);
  if (text === null || LINK_OR_EMAIL.test(text)) return null;
  return (text.match(/\p{Nd}/gu) ?? []).length < CONTACT_DIGITS ? text : null;
}

export function readText(value: unknown, maxLength = Infinity): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 && text.length <= maxLength ? text : null;
}

function readYesNo(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function readPositiveCount(value: unknown): number | null {
  return readCount(value) || null;
}

export function readCount(value: unknown): number | null {
  const count = readNumber(value);
  return Number.isSafeInteger(count) ? count : null;
}

export function readPositive(value: unknown): number | null {
  return readNumber(value) || null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === 'string') return NUMBER_TEXT.test(value.trim()) ? Number(value.replace(/,/g, '')) : null;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function readOption<T extends string>(options: Options<T>, value: unknown): T | null {
  return isOption(options, value) ? value : null;
}

function isOption<T extends string>(options: Options<T>, value: unknown): value is T {
  return typeof value === 'string' && Object.hasOwn(options, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
