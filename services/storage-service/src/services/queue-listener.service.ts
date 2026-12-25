import { Queue, QueueEvents } from 'bullmq';
import { CONFIG } from '../config';
import type { JobOutcomeService } from './job-outcome.service';
import type { FetchResult } from '../types';

export class QueueListenerService {
  private queue: Queue;
  private queueEvents: QueueEvents;
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly outcomes: JobOutcomeService) {
    this.queue = new Queue(CONFIG.queue.name, {
      connection: {
        host: CONFIG.redis.host,
        port: CONFIG.redis.port,
      },
    });

    this.queueEvents = new QueueEvents(CONFIG.queue.name, {
      connection: {
        host: CONFIG.redis.host,
        port: CONFIG.redis.port,
      },
    });
  }

  async start(): Promise<void> {
    console.log(`Queue listener started for: ${CONFIG.queue.name}`);

    this.queueEvents.on('completed', ({ jobId, returnvalue }) => {
      const storing = this.store(jobId, returnvalue as unknown as FetchResult);
      this.running.add(storing);
      void storing.finally(() => this.running.delete(storing));
    });

    this.queueEvents.on('failed', async ({ jobId, failedReason }) => {
      try {
        const job = await this.queue.getJob(jobId);
        if (job && job.data) {
          const progress = job.progress as { statusCode?: number };
          this.outcomes.recordFailure(job.data.jobId, job.data.url, failedReason, progress.statusCode);
        } else {
          console.error(`Failed job ${jobId} is no longer in the queue, its outcome is unknown`);
        }
      } catch (error) {
        console.error(`Failed to log failed job ${jobId}:`, error);
      }
    });

    this.queueEvents.on('error', (error) => {
      console.error('Queue events error:', error);
    });
  }

  async close(): Promise<void> {
    await this.queueEvents.close();
    await Promise.all(this.running);
    await this.queue.close();
    console.log('Queue listener closed');
  }

  private async store(jobId: string, result: FetchResult): Promise<void> {
    try {
      await this.outcomes.recordFetched(result);

      const job = await this.queue.getJob(jobId);
      if (job) {
        await job.remove();
        console.log(`Job ${jobId} removed from queue`);
      }
    } catch (error) {
      console.error(`Failed to store job ${jobId}:`, error);
    }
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
