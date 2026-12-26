import { Queue, QueueEvents } from 'bullmq';
import { CONFIG } from '../config';
import type { RawPageStore } from '../raw-pages/raw-page-store';
import type { JobOutcomeService } from './job-outcome.service';
import { QueueDrainer } from './queue-drainer';

const MAX_QUEUE_EVENTS = 10;

export class QueueListenerService {
  private queue: Queue;
  private queueEvents: QueueEvents;
  private readonly drainer: QueueDrainer;

  constructor(
    private readonly outcomes: JobOutcomeService,
    pages: Pick<RawPageStore, 'save' | 'isFull'>,
    onPageSaved: () => void
  ) {
    this.queue = new Queue(CONFIG.queue.name, {
      connection: {
        host: CONFIG.redis.host,
        port: CONFIG.redis.port,
      },
      streams: { events: { maxLen: MAX_QUEUE_EVENTS } },
    });
    this.drainer = new QueueDrainer(this.queue, pages, outcomes, onPageSaved);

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
        if (job && job.data) {
          const progress = job.progress as { statusCode?: number };
          await this.outcomes.recordFailure(job.data, failedReason, progress.statusCode);
        } else {
          console.error(`Failed job ${jobId} is no longer in the queue, its outcome is unknown`);
        }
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
