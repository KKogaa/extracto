import type { ConnectionOptions, WorkerOptions } from 'bullmq';

export interface WorkerSettings {
  concurrency: number;
  keepFailedJobs: number;
  limiter: { max: number; duration: number };
}

export function buildWorkerOptions(connection: ConnectionOptions, settings: WorkerSettings): WorkerOptions {
  return {
    connection,
    autorun: false,
    concurrency: settings.concurrency,
    limiter: settings.limiter,
    removeOnComplete: {
      count: -1,
    },
    removeOnFail: {
      count: settings.keepFailedJobs,
    },
  };
}
