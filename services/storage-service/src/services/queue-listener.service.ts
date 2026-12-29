import { Queue, QueueEvents } from 'bullmq';
import { CONFIG } from '../config';
import type { RawPageStore } from '../raw-pages/raw-page-store';
import type { StoredJob } from '../types';
import { logOnlyAdvertOutcomes, type AdvertOutcomes } from './advert-outcomes';
import type { JobOutcomeService } from './job-outcome.service';
import { QueueDrainer } from './queue-drainer';

const MAX_QUEUE_EVENTS = 10;

export interface FailedJobRecord {
  data?: StoredJob;
  progress?: unknown;
}

export async function recordFailedJob(
  jobId: string,
  job: FailedJobRecord | undefined,
  failedReason: string,
  deps: {
    outcomes: Pick<JobOutcomeService, 'recordFailure'>;
    advertOutcomes: Pick<AdvertOutcomes, 'recordFailure'>;
    pages: Pick<RawPageStore, 'saveFailure'>;
    onPageSaved: () => void;
  }
): Promise<void> {
  if (!job?.data) {
    console.error(`Failed job ${jobId} is no longer in the queue, its outcome is unknown`);
    return;
  }
  const progress = job.progress as { statusCode?: number } | undefined;
  if (job.data.advert) {
    await deps.advertOutcomes.recordFailure(
      { ...job.data, advert: job.data.advert },
      failedReason,
      progress?.statusCode
    );
    return;
  }
  if (job.data.collection && job.data.nextPages && job.data.nextPages.length > 0) {
    await deps.pages.saveFailure(job.data, failedReason, progress?.statusCode);
    deps.onPageSaved();
    return;
  }
  await deps.outcomes.recordFailure(job.data, failedReason, progress?.statusCode);
}

export class QueueListenerService {
  private queue: Queue;
  private queueEvents: QueueEvents;
  private readonly drainer: QueueDrainer;

  constructor(
    private readonly outcomes: JobOutcomeService,
    private readonly pages: Pick<RawPageStore, 'save' | 'saveFailure' | 'isFull'>,
    private readonly onPageSaved: () => void,
    private readonly advertOutcomes: Pick<AdvertOutcomes, 'recordFailure'> = logOnlyAdvertOutcomes
  ) {
    this.queue = new Queue(CONFIG.queue.name, {
      connection: {
        host: CONFIG.redis.host,
        port: CONFIG.redis.port,
      },
      streams: { events: { maxLen: MAX_QUEUE_EVENTS } },
    });
    this.drainer = new QueueDrainer(this.queue, pages, outcomes, onPageSaved, advertOutcomes);

    this.queueEvents = new QueueEvents(CONFIG.queue.name, {
      connection: {
        host: CONFIG.redis.host,
        port: CONFIG.redis.port,
      },
    });
  }

  async start(): Promise<void> {
    console.log(`Queue listener started for: ${CONFIG.queue.name}`);

    this.queueEvents.on('completed', () => this.drainer.request());

    this.queueEvents.on('failed', async ({ jobId, failedReason }) => {
      try {
        const job = await this.queue.getJob(jobId);
        await recordFailedJob(jobId, job, failedReason, {
          outcomes: this.outcomes,
          advertOutcomes: this.advertOutcomes,
          pages: this.pages,
          onPageSaved: this.onPageSaved,
        });
      } catch (error) {
        console.error(`Failed to record failed job ${jobId}:`, error);
      }
    });

    this.queueEvents.on('error', (error) => {
      console.error('Queue events error:', error);
    });

    await this.drainer.start();
  }

  async close(): Promise<void> {
    await Promise.all([this.drainer.stop(), this.queueEvents.close()]);
    await this.queue.close();
    console.log('Queue listener closed');
  }

  async getQueueStats(): Promise<void> {
    const [waiting, active, completed, failed] = await Promise.all([
      this.queue.getWaitingCount(),
      this.queue.getActiveCount(),
      this.queue.getCompletedCount(),
      this.queue.getFailedCount(),
    ]);

    console.log('Queue Stats:', { waiting, active, completed, failed });
  }
}
