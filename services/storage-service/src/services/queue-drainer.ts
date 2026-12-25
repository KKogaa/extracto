import type { Queue } from 'bullmq';
import type { FetchResult } from '../types';
import type { JobOutcomeService } from './job-outcome.service';

const DRAIN_INTERVAL_MS = 60_000;

export class QueueDrainer {
  private pass: Promise<void> = Promise.resolve();
  private nextPass?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly queue: Pick<Queue<Pick<FetchResult, 'jobId' | 'url'>, FetchResult>, 'getRanges' | 'getJob'>,
    private readonly outcomes: Pick<JobOutcomeService, 'recordFetched' | 'recordFailure'>
  ) {}

  start(): Promise<void> {
    this.timer = setInterval(() => this.requestDrain(), DRAIN_INTERVAL_MS);
    return this.drain();
  }

  requestDrain(): void {
    this.drain().catch((error) => console.error('Failed to list the completed jobs:', error));
  }

  drain(): Promise<void> {
    const startPass = () => {
      this.nextPass = undefined;
      this.pass = this.storeCompletedJobs();
      return this.pass;
    };
    this.nextPass ??= this.pass.then(startPass, startPass);
    return this.nextPass;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.allSettled([this.pass]);
  }

  private async storeCompletedJobs(): Promise<void> {
    if (this.stopped) return;

    const oldestFirst = await this.queue.getRanges(['completed'], 0, -1, true);
    for (const id of oldestFirst) {
      if (this.stopped) return;
      await this.store(id);
    }
  }

  private async store(id: string): Promise<void> {
    try {
      const job = await this.queue.getJob(id);
      if (!job) return;

      if (job.returnvalue) {
        await this.outcomes.recordFetched(job.returnvalue);
      } else {
        this.outcomes.recordFailure(job.data.jobId, job.data.url, 'The completed job holds no result');
      }
      await job.remove();
      console.log(`Job ${id} removed from queue`);
    } catch (error) {
      console.error(`Job ${id} stays in the queue and is tried again within a minute:`, error);
    }
  }
}
