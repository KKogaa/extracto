import { config } from 'dotenv';
import { MATCH_MODES, MATCH_RULES, type MatchMode, type MatchRule } from '../services/match-homes';

config();

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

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
    database: 'extracto',
    collection: 'raw_pages',
    connectTimeoutMs: 5_000,
    socketTimeoutMs: 9_000,
    deadlineMs: 9_000,
    // A MongoDB document holds 16 MiB; the rest of it is left for the other fields.
    maxContentBytes: 15 * 1024 * 1024,
    retentionDays: Number(process.env.RAW_PAGES_RETENTION_DAYS || 14),
    maxGb: Number(process.env.RAW_PAGES_MAX_GB || 10),
    sizeCheckIntervalMs: 60 * 60 * 1000,
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  permissionRecordsPath: process.env.PERMISSION_RECORDS_PATH || '',
  queue: {
    name: 'fetch-queue',
  },
  passes: {
    intervalMs: 60_000,
    maxFailures: 3,
  },
  fetchApi: {
    baseUrl: process.env.FETCH_API_URL || 'http://localhost:3000',
    timeoutMs: 9_000,
  },
  collections: {
    abandonedAfterMs: 24 * 60 * 60 * 1000,
    abandonedCheckIntervalMs: 60 * 60 * 1000,
    minFailedInARow: 2,
    confirmedNextLinkHosts: ['urbania.pe'],
  },
  photos: {
    maxPerListing: 50,
    maxUrlLength: 2048,
    hosts: {
      'urbania.pe': ['img10.naventcdn.com'],
      'adondevivir.com': ['img10.naventcdn.com'],
      'properati.com.pe': ['img.properati.com', 'images.proppit.com', 'multimedia.properati.com'],
      'nexoinmobiliario.pe': ['e.nexoinmobiliario.pe'],
      'roommatesperu.com': ['roommatesperu.com'],
      'roomver.com': ['www.roomver.com'],
    } as Record<string, string[]>,
  },
  photoCopies: {
    r2: {
      endpoint: process.env.PHOTO_COPIES_R2_ENDPOINT || '',
      bucket: process.env.PHOTO_COPIES_R2_BUCKET || '',
      accessKeyId: process.env.PHOTO_COPIES_R2_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.PHOTO_COPIES_R2_SECRET_ACCESS_KEY || '',
      timeoutMs: 30_000,
    },
    download: {
      timeoutMs: 5_000,
      maxBytes: 5_000_000,
    },
    images: {
      maxSide: 8_192,
      maxPixels: 40_000_000,
      sizes: [
        { width: 320, maxBytes: 60_000 },
        { width: 640, maxBytes: 60_000 },
        { width: 960, maxBytes: 150_000 },
      ],
      qualities: [70, 50, 30, 15],
      fullQuality: 80,
    },
    passIntervalMs: 30 * 60 * 1000,
    paceMs: 5_000,
    retryAfterMs: 24 * 60 * 60 * 1000,
    maxBusyInARow: 5,
    maxStoredBytes: 9_000_000_000,
    abandonedAfterMs: 60 * 60 * 1000,
    deletesAtOnce: 8,
    orphanAgeMs: 24 * 60 * 60 * 1000,
    maxOrphans: 1_000,
    shutdownWaitMs: 25_000,
    maxTries: 3,
    newPhotoWindowMs: 48 * 60 * 60 * 1000,
    batchSize: 40,
    batchMinShare: 0.9,
    batchRatioTolerance: 0.01,
    hashesPerPass: 500,
    checkedUntil: parseCheckedUntil(process.env.PHOTO_COPIES_CHECKED_UNTIL),
  },
  homeMatching: {
    mode: parseMatchMode(process.env.HOME_MATCHING),
    rules: parseMatchRules(process.env.HOME_MATCHING_RULES),
    intervalMs: 6 * 60 * 60 * 1000,
  },
  advertPages: {
    unansweredAfterMs: 60 * 60 * 1000,
    retryAfterMs: 24 * 60 * 60 * 1000,
    maxTries: 3,
    maxNotAdvertStreak: 3,
    surveyLimit: 20,
  },
  telegramAlert: {
    apiUrl: 'https://api.telegram.org',
    botToken: process.env.RUN_ALERT_TELEGRAM_BOT_TOKEN || '',
    chatId: process.env.RUN_ALERT_TELEGRAM_CHAT_ID || '',
    timeoutMs: 9_000,
  },
  runCheck: {
    failedShare: Number(process.env.RUN_ALERT_FAILED_SHARE || 0.5),
    newHomesShare: Number(process.env.RUN_ALERT_NEW_HOMES_SHARE || 0.2),
    deadlineMs: Number(process.env.RUN_ALERT_DEADLINE_HOURS || 6) * 60 * 60 * 1000,
    minEarlierRuns: 3,
    minMedianNewHomes: 10,
    submissionSettleMs: 30 * 60 * 1000,
    lookbackMs: 48 * 60 * 60 * 1000,
  },
} as const;

export function parseMatchMode(value: string | undefined): MatchMode {
  const name = value?.trim() || 'off';
  const mode = MATCH_MODES.find((known) => known === name);
  if (!mode) console.warn(`Invalid HOME_MATCHING, treating it as off. Use ${MATCH_MODES.join(', ')}`);
  return mode ?? 'off';
}

export function parseMatchRules(value: string | undefined): MatchRule[] {
  const names = (value?.trim() || 'same-file').split(',').map((name) => name.trim());
  const unknown = names.filter((name) => !MATCH_RULES.some((rule) => rule === name));
  if (unknown.length > 0) console.warn(`Unknown names in HOME_MATCHING_RULES are ignored: ${unknown.join(', ')}`);
  return MATCH_RULES.filter((rule) => names.includes(rule));
}

export function parseCheckedUntil(value: string | undefined): string {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return '';
  const date = new Date(trimmed);
  if (!UTC_TIME.test(trimmed) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== trimmed.slice(0, 19)) {
    console.warn('Invalid PHOTO_COPIES_CHECKED_UNTIL, treating it as empty');
    return '';
  }
  return date.toISOString();
}
