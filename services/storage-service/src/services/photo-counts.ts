import type { ListingPhotos, PhotoReading } from '../types/listing-photos.types';
import type { Rejection } from '../types/rejection.types';

interface AllowedPage {
  allowed: true;
  listings: number;
  listingsWithPhotos: number;
  kept: number;
  dropped: Rejection[];
}

export type PagePhotoCounts = { allowed: false } | AllowedPage;

export interface RunPhotoCounts {
  allowed: boolean | null;
  listings: number;
  listingsWithPhotos: number;
  photosKept: number;
  dropped: Record<string, number>;
}

export function countPhotos({ listings, dropped }: PhotoReading): AllowedPage {
  return {
    allowed: true,
    listings: listings.length,
    listingsWithPhotos: listings.filter(hasPhotos).length,
    kept: sum(listings.map(({ photos }) => photos.length)),
    dropped,
  };
}

export function hasPhotos({ photos }: ListingPhotos): boolean {
  return photos.length > 0;
}

export function sumPhotoCounts(pages: PagePhotoCounts[]): RunPhotoCounts {
  const allowed = pages.filter((page): page is AllowedPage => page.allowed);
  const dropped: Record<string, number> = {};
  for (const { reason, count } of allowed.flatMap((page) => page.dropped)) {
    dropped[reason] = (dropped[reason] ?? 0) + count;
  }
  return {
    allowed: pages.length === 0 ? null : allowed.length > 0,
    listings: sum(allowed.map(({ listings }) => listings)),
    listingsWithPhotos: sum(allowed.map(({ listingsWithPhotos }) => listingsWithPhotos)),
    photosKept: sum(allowed.map(({ kept }) => kept)),
    dropped,
  };
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}
