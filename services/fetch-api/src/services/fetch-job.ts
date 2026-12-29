import { createHash } from 'node:crypto';
import type { JobsOptions } from 'bullmq';
import { CONFIG } from '../config';
import type { AdvertPage, CollectionPage } from '../types';

// BullMQ refuses ':' in a custom id, hence the hash.
function pageId({ search, startedAt, page }: CollectionPage): string {
  return `job-${createHash('sha256').update(JSON.stringify([search, startedAt, page])).digest('hex')}`;
}

function advertId(url: string, { requestedAt }: AdvertPage): string {
  return `advert-${createHash('sha256').update(JSON.stringify([url, requestedAt])).digest('hex')}`;
}

export function fetchJobIdentity(
  collection?: CollectionPage,
  advert?: AdvertPage,
  url?: string
): { jobId: string; options: JobsOptions } {
  if (advert) {
    if (url === undefined) throw new Error('Advert job requires url');
    const jobId = advertId(url, advert);
    return {
      jobId,
      options: { jobId, attempts: CONFIG.queue.advertAttempts },
    };
  }
  const stableId = collection && pageId(collection);
  return {
    jobId: stableId ?? `job-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    options: {
      jobId: stableId,
      attempts: CONFIG.queue.pageAttempts,
      backoff: { type: 'fixed', delay: CONFIG.queue.pageRetryDelayMs },
    },
  };
}
