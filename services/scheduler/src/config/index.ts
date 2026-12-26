import dotenv from 'dotenv';
dotenv.config();

export const CONFIG = {
  nodeEnv: process.env.NODE_ENV || 'development',
  fetchApi: {
    baseUrl: process.env.FETCH_API_URL || 'http://localhost:3000',
    scrapeEndpoint: '/fetch',
    submitAttempts: 3,
    submitRetryDelayMs: 10_000,
  },
  scheduler: {
    schedulesDir: process.env.SCHEDULES_DIR || './src/schedules',
    timezone: process.env.TIMEZONE || 'America/Lima',
    resumeWithinMs: 2 * 60 * 60 * 1000,
  },
  logging: {
    level: process.env.LOG_LEVEL || 'info',
  },
};
