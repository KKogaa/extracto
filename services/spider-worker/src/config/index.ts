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
  },
  robots: {
    agent: 'extracto',
    timeoutMs: 10_000,
    maxBytes: 512 * 1024,
    maxRedirects: 5,
    keepMs: 60 * 60_000,
    retryMs: 60_000,
    maxCrawlDelaySeconds: 60,
  },
  browser: {
    contactUrl: 'https://github.com/KKogaa/extracto',
    viewport: { width: 1920, height: 1080 },
    locale: 'es-PE',
  },
} as const;
