import type { RealEstateListing } from '../types/real-estate.types';
import { isRoomLike } from './listing-normalizer';

const COMPARED_FACTS = [
  'addressKey',
  'areaM2',
  'bedrooms',
  'operation',
  'propertyType',
  'bathrooms',
  'balcony',
  'parking',
] as const;

export type ComparedFact = (typeof COMPARED_FACTS)[number];
export type HomeFacts = Pick<RealEstateListing, ComparedFact | 'rentalUnit' | 'roommateOption'>;
type ListingId = Pick<RealEstateListing, 'domain' | 'listingId'>;
export type KnownHome = HomeFacts & { links: (ListingId & { active: boolean })[] };

export function findHome<Home extends KnownHome>(listing: HomeFacts & ListingId, homes: Home[]): Home | null {
  const [match, ...others] = homes.filter((home) => isSameHome(listing, home));
  return match && others.length === 0 && !hasOtherActiveLink(match, listing) ? match : null;
}

export function isSameHome(a: HomeFacts, b: HomeFacts): boolean {
  return isIdentified(a) && isIdentified(b) && !contradicts(a, b);
}

export function contradicts(a: HomeFacts, b: HomeFacts): boolean {
  if (isRoomLike(a) || isRoomLike(b)) return true;
  return contradictingFacts(a, b).length > 0;
}

export function contradictingFacts(a: Pick<HomeFacts, ComparedFact>, b: Pick<HomeFacts, ComparedFact>): ComparedFact[] {
  return COMPARED_FACTS.filter((fact) => isStated(a[fact]) && isStated(b[fact]) && a[fact] !== b[fact]);
}

function isIdentified({ rentalUnit, addressKey, areaM2, bedrooms, operation, propertyType }: HomeFacts): boolean {
  return rentalUnit === 'whole_home' && [addressKey, areaM2, bedrooms, operation, propertyType].every(isStated);
}

function isStated(fact: HomeFacts[keyof HomeFacts]): boolean {
  return fact !== null && fact !== 'other';
}

function hasOtherActiveLink({ links }: KnownHome, { domain, listingId }: ListingId): boolean {
  return links.some((link) => link.active && link.domain === domain && link.listingId !== listingId);
}
