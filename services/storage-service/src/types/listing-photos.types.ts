import type { ListingKey } from './real-estate.types';
import type { Rejection } from './rejection.types';

export interface PhotoSize {
  url: string;
  width?: number;
  density?: number;
}

export interface PhotoCandidate {
  sizes: PhotoSize[];
  sizelessUrl?: string;
}

export interface ListingGallery {
  listing: ListingKey;
  images: PhotoCandidate[];
}

export interface Photo {
  key: string;
  url: string;
}

export interface ListingPhotos {
  listing: ListingKey;
  photos: Photo[];
}

export interface PhotoReading {
  listings: ListingPhotos[];
  dropped: Rejection[];
}
