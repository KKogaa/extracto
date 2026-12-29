import type { Queue } from 'bullmq';
import { CONFIG } from '../config';
import type { RawPageStore } from '../raw-pages/raw-page-store';
import type { FetchResult, StoredJob } from '../types';
import { logOnlyAdvertOutcomes, type AdvertOutcomes } from './advert-outcomes';
import type { JobOutcomeService } from './job-outcome.service';
import { PassLoop } from './pass-loop';

export class QueueDrainer extends PassLoop {
  constructor(
    private readonly queue: Pick<Queue<StoredJob, FetchResult>, 'getRanges' | 'getJob'>,
    private readonly pages: Pick<RawPageStore, 'save' | 'isFull'>,
    private readonly outcomes: Pick<JobOutcomeService, 'recordFailure'>,
    private readonly onPageSaved: () => void,
    private readonly advertOutcomes: Pick<AdvertOutcomes, 'recordFailure'> = logOnlyAdvertOutcomes
  ) {
    super('Failed to list the completed jobs');
  }

  start(): Promise<void> {
    this.repeat();
    return this.run();
  }

  protected async pass(): Promise<void> {
    const oldestFirst = await this.queue.getRanges(['completed'], 0, -1, true);
    let failures = 0;
    for (const id of oldestFirst) {
      if (this.stopped || this.pages.isFull || failures === CONFIG.passes.maxFailures) return;
      if (!(await this.empty(id))) failures++;
    }
  }

  private async empty(id: string): Promise<boolean> {
    try {
      const job = await this.queue.getJob(id);
      if (!job) return true;

      if (job.returnvalue) {
        await this.pages.save(job.returnvalue, job.data.collection, job.data.nextPages, job.data.advert);
      } else if (job.data.advert) {
        await this.advertOutcomes.recordFailure(
          { ...job.data, advert: job.data.advert },
          'The completed job holds no result'
        );
      } else {
        await this.outcomes.recordFailure(job.data, 'The completed job holds no result');
      }
      await job.remove();
      console.log(`Job ${job.data.jobId} removed from queue`);
      this.onPageSaved();
      return true;
    } catch (error) {
      console.error(`Job ${id} stays in the queue and is tried again within a minute:`, error);
      return false;
    }
  }
}
