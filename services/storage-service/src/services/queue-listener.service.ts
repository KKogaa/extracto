import { Queue, QueueEvents } from 'bullmq';
import { CONFIG } from '../config';
import { StorageService } from './storage.service';
import { JobOutcomeService } from './job-outcome.service';
import { ProductStorageService } from './product-storage.service';
import { RealEstateStorageService } from './real-estate-storage.service';
import type { FetchResult } from '../types';

export class QueueListenerService {
  private queue: Queue;
  private queueEvents: QueueEvents;
  private outcomes: JobOutcomeService;

  constructor(
    storageService: StorageService,
    productStorage?: ProductStorageService,
    realEstateStorage?: RealEstateStorageService
  ) {
    this.outcomes = new JobOutcomeService(
      storageService,
      productStorage || new ProductStorageService(),
      realEstateStorage || new RealEstateStorageService()
    );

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

    // Listen for completed jobs
    this.queueEvents.on('completed', async ({ jobId, returnvalue }) => {
      try {
        console.log(`Job ${jobId} completed, saving to MongoDB...`);

        await this.outcomes.recordFetched(returnvalue as unknown as FetchResult);
        console.log(`Successfully stored job ${jobId}`);

        // Clean up the job from Redis after successful processing
        const job = await this.queue.getJob(jobId);
        if (job) {
          await job.remove();
          console.log(`Job ${jobId} removed from queue`);
        }
      } catch (error) {
        console.error(`Failed to store job ${jobId}:`, error);
      }
    });

    // Listen for failed jobs and save them with error information
    this.queueEvents.on('failed', async ({ jobId, failedReason }) => {
      try {
        console.log(`Job ${jobId} failed: ${failedReason}`);

        // Get the job data to extract URL
        const job = await this.queue.getJob(jobId);
        if (job && job.data) {
          const progress = job.progress as { statusCode?: number };
          await this.outcomes.recordFailure(job.data.jobId, job.data.url, failedReason, progress.statusCode);
          console.log(`Saved failed job ${jobId} to MongoDB`);

          // Clean up the job from Redis after recording the failure
          await job.remove();
          console.log(`Failed job ${jobId} removed from queue`);
        } else {
          console.error(`Failed job ${jobId} is no longer in the queue, nothing recorded`);
        }
      } catch (error) {
        console.error(`Failed to store failed job ${jobId}:`, error);
      }
    });

    this.queueEvents.on('error', (error) => {
      console.error('Queue events error:', error);
    });
  }

  async close(): Promise<void> {
    await this.queueEvents.close();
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
