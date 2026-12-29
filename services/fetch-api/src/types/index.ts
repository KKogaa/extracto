import { Action, ActionResult } from './actions';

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
  actions?: Action[];
  options?: FetchJobData['options'];
  collection: CollectionPage;
}

export interface FetchJobData {
  url: string;
  jobId: string;
  actions?: Action[];
  options?: {
    waitFor?: string;
    timeout?: number;
    screenshot?: boolean;
    headers?: Record<string, string>;
  };
  collection?: CollectionPage;
  nextPages?: PageRequest[];
  advert?: AdvertPage;
}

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

export interface JobRequest {
  url: string;
  actions?: Action[];
  options?: FetchJobData['options'];
  collection?: CollectionPage;
  nextPages?: PageRequest[];
  advert?: AdvertPage;
}

export * from './actions';
