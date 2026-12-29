import type { Job, Queue } from 'bullmq';
import { CONFIG } from '../config';
import type { FetchJobData } from '../types';
import { fetchJobIdentity } from './fetch-job';

interface SubmittedPages {
  exists(key: string): Promise<number>;
  set(key: string, value: number, unit: 'EX', seconds: number): Promise<unknown>;
}

interface PageSubmission {
  jobId: Job['id'];
  status: 'queued' | 'already_submitted';
}

export async function submitPage(
  queue: Pick<Queue<FetchJobData>, 'add'>,
  submittedPages: SubmittedPages,
  page: Omit<FetchJobData, 'jobId'>
): Promise<PageSubmission> {
  const { jobId, options } = fetchJobIdentity(page.collection, page.advert, page.url);
  const remember = Boolean(page.collection || page.advert);
  const marker = `${CONFIG.queue.submittedPagePrefix}${jobId}`;
  if (remember && (await submittedPages.exists(marker))) {
    return { jobId, status: 'already_submitted' };
  }

  const job = await queue.add('fetch-page', { ...page, jobId }, options);
  if (remember) {
    await submittedPages.set(marker, 1, 'EX', CONFIG.queue.submittedPageTtlSeconds);
  }
  return { jobId: job.id, status: 'queued' };
}
