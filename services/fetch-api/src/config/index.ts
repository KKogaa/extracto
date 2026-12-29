import { config } from 'dotenv';

config();

export const CONFIG = {
  port: parseInt(process.env.PORT || '3000', 10),
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  permissionRecordsPath: process.env.PERMISSION_RECORDS_PATH || '',
  queue: {
    name: 'fetch-queue',
    pageAttempts: 3,
    advertAttempts: 1,
    advertMaxIdLength: 200,
    pageRetryDelayMs: 60_000,
    submittedPagePrefix: 'extracto:submitted:',
    submittedPageTtlSeconds: 24 * 60 * 60,
  },
} as const;
