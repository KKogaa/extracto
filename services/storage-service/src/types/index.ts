export interface FetchResult {
  jobId: string;
  url: string;
  html: string;
  screenshot?: string;
  statusCode?: number;
  headers?: Record<string, string>;
  fetchedAt: Date;
  actionResults?: ActionResult[];
  extractedData?: Record<string, any>;
}

export interface AdvertPage {
  id: string;
  requestedAt: string;
}

export interface CollectionPage {
  search: string;
  startedAt: string;
  page: number;
  pages: number;
  pageParam?: string;
}

export interface PageRequest {
  url: string;
  collection: CollectionPage;
  [field: string]: unknown;
}

export interface StoredJob extends Pick<FetchResult, 'jobId' | 'url'> {
  collection?: CollectionPage;
  nextPages?: PageRequest[];
  advert?: AdvertPage;
}

export interface ActionResult {
  success: boolean;
  action: any;
  data?: any;
  error?: string;
  duration: number;
}

export type JobState = 'completed' | 'failed' | 'needs_review' | 'unknown';

export * from './product.types';
