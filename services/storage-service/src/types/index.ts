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

export interface CollectionPage {
  search: string;
  startedAt: string;
  page: number;
  pages: number;
  pageParam?: string;
}

export interface StoredJob extends Pick<FetchResult, 'jobId' | 'url'> {
  collection?: CollectionPage;
}

export interface ActionResult {
  success: boolean;
  action: any;
  data?: any;
  error?: string;
  duration: number;
}

export type JobState = 'completed' | 'failed' | 'needs_review' | 'unknown';

export interface StoredResult extends FetchResult {
  _id?: string;
  storedAt: Date;
  state: JobState;
  domain: string;
  failureReason?: string;
}

export * from './product.types';
