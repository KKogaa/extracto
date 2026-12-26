import { createHash } from 'node:crypto';
import type { JobsOptions } from 'bullmq';
import { CONFIG } from '../config';
import type { CollectionPage } from '../types';

// BullMQ refuses ':' in a custom id, hence the hash.
function pageId({ search, startedAt, page }: CollectionPage): string {
  return `job-${createHash('sha256').update(JSON.stringify([search, startedAt, page])).digest('hex')}`;
}

export function fetchJobIdentity(collection?: CollectionPage): { jobId: string; options: JobsOptions } {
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
