import type { PageOutcome } from '../raw-pages/raw-page-store';
import type { AdvertPage, FetchResult, StoredJob } from '../types';

export interface AdvertOutcomes {
  recordFetched(result: FetchResult, advert: AdvertPage): Promise<PageOutcome>;
  recordReprocessed(result: FetchResult, advert: AdvertPage): Promise<PageOutcome>;
  recordFailure(job: StoredJob & { advert: AdvertPage }, reason: string, statusCode?: number): Promise<void>;
}

export function logAdvertOutcome(
  jobId: string,
  url: string,
  advertId: string,
  outcome: string,
  photos: number | null,
  statusCode: number | null
): void {
  const line = {
    event: 'advert_page',
    jobId,
    site: siteOf(url),
    advertId,
    outcome,
    photos,
    statusCode,
  };
  console.log(JSON.stringify(line));
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return 'unknown';
  }
}

export const logOnlyAdvertOutcomes: AdvertOutcomes = {
  async recordFetched(result, advert) {
    logAdvertOutcome(result.jobId, result.url, advert.id, 'unhandled', null, result.statusCode ?? null);
    return { state: 'completed', reason: null, parserVersion: null };
  },
  async recordReprocessed(result, advert) {
    logAdvertOutcome(result.jobId, result.url, advert.id, 'unhandled', null, result.statusCode ?? null);
    return { state: 'completed', reason: null, parserVersion: null };
  },
  async recordFailure(job, _reason, statusCode) {
    logAdvertOutcome(job.jobId, job.url, job.advert.id, 'failed', null, statusCode ?? null);
  },
};
