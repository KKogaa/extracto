import type { ListingGallery, PhotoCandidate } from './listing-photos.types';
import type { Rejection } from './rejection.types';

export interface Money {
  amount: number;
  currency: 'PEN' | 'USD' | null;
}

export interface RealEstateListing {
  listingId: string;
  domain: string;
  url: string;
  operation: 'rent' | 'sale' | 'vacation_rental' | 'other';
  propertyType: 'apartment' | 'house' | 'condo' | 'land' | 'commercial' | 'office' | 'other';
  price: (Money & { usdAmount: number | null }) | null;
  maintenance: Money | 'included' | null;
  areaM2: number | null;
  builtAreaM2: number | null;
  ageYears: number | null;
  saleCondition: 'new' | 'resale' | null;
  bedrooms: number | null;
  bathrooms: number | null;
  district: string | null;
  balcony: boolean | null;
  parking: boolean | null;
  petsAllowed: boolean | null;
  furnished: boolean | null;
  fridge: boolean | null;
  washingMachine: boolean | null;
  publishedAt: string | null;
  rentalUnit: 'whole_home' | 'private_room' | 'shared_room' | 'unknown';
  roommateOption: boolean | null;
  rentalEvidence: { source: 'category' | 'words'; value: string } | null;
  bathroomType: 'private' | 'shared' | null;
  maxOccupants: number | null;
  currentHousemates: number | null;
  tenantPreference: string | null;
  billsIncluded: 'all' | 'some' | 'none' | null;
  billsCovered: ('water' | 'electricity' | 'gas' | 'internet')[] | null;
  billsCoveredBy: 'rent' | 'maintenance' | null;
  minimumStayMonths: number | null;
  visitorsAllowed: boolean | null;
  smokingAllowed: boolean | null;
  sharedAreas: ('kitchen' | 'living_room' | 'dining_room' | 'laundry' | 'terrace' | 'patio')[] | null;
  address: string | null;
  addressKey: string | null;
  cardOnly?: true;
}

export type ListingKey = [domain: string, listingId: string, operation: RealEstateListing['operation']];

export type ListingCandidate = { [K in keyof RealEstateListing]?: unknown } & {
  category?: unknown;
  title?: unknown;
  description?: unknown;
  roomAreaM2?: unknown;
  photos?: PhotoCandidate[];
};

export interface RealEstateExtractionResult {
  listings: RealEstateListing[];
  rejections: Rejection[];
  unread: ListingKey[];
  galleries: ListingGallery[];
  metadata: {
    totalExtracted: number;
    source: string;
    extractedAt: Date;
    strategyUsed?: string;
    parserVersion: number | null;
    errors?: string[];
  };
}

export interface ExtractionStrategy {
  name: string;
  domain: string;
  readonly version: number;
  extract(html: string, url: string): ListingCandidate[];
  whyPartial?(html: string, url: string): string | undefined;
}
