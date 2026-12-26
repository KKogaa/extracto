import { config } from 'dotenv';

config();

export const CONFIG = {
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  permissionRecordsPath: process.env.PERMISSION_RECORDS_PATH || '',
  queue: {
    name: 'fetch-queue',
    keepFailedJobs: 1000,
    maxCompletedJobs: 20,
    backlogCheckIntervalMs: 5_000,
    maxEvents: 10,
    concurrency: parseInt(process.env.QUEUE_CONCURRENCY || '5', 10),
    limiter: {
      max: 3,
      duration: 8_000,
    },
  },
  browser: {
    // The full Chromium build: the default headless shell names itself in its client hints.
    channel: 'chromium',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
    ],
    viewport: { width: 1920, height: 1080 },
    locale: 'es-PE',
  },
} as const;
