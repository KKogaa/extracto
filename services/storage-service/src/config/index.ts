import { config } from 'dotenv';

config();

export const CONFIG = {
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
  },
  turso: {
    url: process.env.TURSO_DATABASE_URL || '',
    authToken: process.env.TURSO_AUTH_TOKEN || '',
  },
  mongodb: {
    url: process.env.MONGODB_URL || '',
    user: process.env.MONGODB_USER || '',
    password: process.env.MONGODB_PASSWORD || '',
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  permissionRecordsPath: process.env.PERMISSION_RECORDS_PATH || '',
  queue: {
    name: 'fetch-queue',
  },
} as const;
