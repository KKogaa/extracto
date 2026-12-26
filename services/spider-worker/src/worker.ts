import { Queue, Worker, Job } from 'bullmq';
import { CONFIG } from './config';
import { BacklogGate } from './services/backlog-gate';
import { asJobError, CollectionError } from './services/collection-error';
import { FetchService } from './services/fetch.service';
import type { FetchJobData, FetchResult } from './types';

const fetchService = new FetchService(CONFIG.permissionRecordsPath);

async function processFetchJob(job: Job<FetchJobData>): Promise<FetchResult> {
  console.log(`Processing job ${job.id} for URL: ${job.data.url}`);

  try {
    const result = await fetchService.fetchPage(job.data);
    console.log(`Job ${job.id} completed successfully`);
    return result;
  } catch (error) {
    console.error(`Job ${job.id} failed:`, error);
    if (error instanceof CollectionError && error.statusCode) {
      // A failed job returns no result, so the status reaches storage as job progress.
      await job.updateProgress({ statusCode: error.statusCode });
    }
    throw asJobError(error);
  }
}

async function main() {
  await fetchService.initialize();

  const connection = { host: CONFIG.redis.host, port: CONFIG.redis.port };
  const queue = new Queue(CONFIG.queue.name, {
    connection,
    streams: { events: { maxLen: CONFIG.queue.maxEvents } },
  });
  const worker = new Worker<FetchJobData, FetchResult>(
    CONFIG.queue.name,
    processFetchJob,
    {
      connection,
      autorun: false,
      concurrency: CONFIG.queue.concurrency,
      removeOnComplete: {
        count: -1,
      },
      removeOnFail: {
        count: CONFIG.queue.keepFailedJobs,
      },
    }
  );
  const backlogGate = new BacklogGate(worker, queue, {
    maxCompletedJobs: CONFIG.queue.maxCompletedJobs,
    checkIntervalMs: CONFIG.queue.backlogCheckIntervalMs,
  });

  worker.on('completed', (job) => {
    console.log(`Job ${job.id} has been completed`);
    void backlogGate.check();
  });

  worker.on('failed', (job, err) => {
    console.error(`Job ${job?.id} has failed with error:`, err.message);
  });

  worker.on('error', (err) => {
    console.error('Worker error:', err);
  });

  queue.on('error', (err) => {
    console.error('Queue error:', err);
  });

  console.log(`Worker started, listening to queue: ${CONFIG.queue.name}`);
  console.log(`Concurrency: ${CONFIG.queue.concurrency}`);

  const shutdown = async (signal: NodeJS.Signals) => {
    console.log(`${signal} received, closing worker...`);
    backlogGate.stop();
    await worker.close();
    await queue.close();
    await fetchService.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await backlogGate.start();
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

