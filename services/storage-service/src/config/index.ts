import { config } from 'dotenv';

config();

export const CONFIG = {
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  },
  mongodb: {
    uri: process.env.MONGODB_URI || 'mongodb://admin:password@localhost:27017',
    database: process.env.MONGODB_DATABASE || 'extracto',
  },
  turso: {
    url: process.env.TURSO_DATABASE_URL || '',
    authToken: process.env.TURSO_AUTH_TOKEN || '',
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  queue: {
    name: 'fetch-queue',
  },
  staleListingHours: parseInt(process.env.STALE_LISTING_HOURS || '26', 10),
  staleSweepIntervalMinutes: parseInt(process.env.STALE_SWEEP_INTERVAL_MINUTES || '60', 10),
} as const;
