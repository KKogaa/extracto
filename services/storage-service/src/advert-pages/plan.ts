import type { CheerioAPI } from 'cheerio';
import type { PhotoCandidate } from '../types/listing-photos.types';

export interface AdvertFacts {
  advertId: string | null;
  photos: PhotoCandidate[];
  address: string | null;
}

export interface AdvertReader {
  readonly version: number;
  read($: CheerioAPI, pageUrl: string): AdvertFacts | null;
}

export interface AdvertAction {
  type: string;
  [field: string]: unknown;
}

export interface AdvertPlan {
  domain: string;
  host: string;
  pathPrefix: string;
  loginPaths: RegExp;
  paceMs: number;
  dailyLimit: number;
  firstBatch: number;
  actions: AdvertAction[];
  reader: AdvertReader;
}

export function advertPrefixUrl(plan: Pick<AdvertPlan, 'host' | 'pathPrefix'>): string {
  return `https://${plan.host}${plan.pathPrefix.replace(/\/?$/, '/')}`;
}
