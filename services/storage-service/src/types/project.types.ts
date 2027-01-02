import type { PhotoCandidate } from './listing-photos.types';
import type { Money } from './real-estate.types';

export interface RealEstateProject {
  projectId: string;
  domain: string;
  url: string;
  priceFrom: Money | null;
  areaMinM2: number | null;
  areaMaxM2: number | null;
  bedroomsMin: number | null;
  bedroomsMax: number | null;
  district: string | null;
  stage: 'planning' | 'construction' | 'ready' | null;
}

export type ProjectCandidate = { [K in keyof RealEstateProject | 'operation']?: unknown } & {
  images?: PhotoCandidate[];
};
