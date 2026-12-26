import { MongoClient } from 'mongodb';
import { RawPageLimits, RawPageRecord, RawPageStore } from './raw-page-store';

export interface MongoConfig extends RawPageLimits {
  url: string;
  user: string;
  password: string;
  database: string;
  collection: string;
  connectTimeoutMs: number;
  socketTimeoutMs: number;
}

export function createRawPageStore(config: MongoConfig): RawPageStore {
  const { url, user, password, retentionDays, maxGb } = config;
  if (!url) throw new Error('MONGODB_URL is not set');
  if (!user) throw new Error('MONGODB_USER is not set');
  if (!password) throw new Error('MONGODB_PASSWORD is not set');
  if (!isPositive(retentionDays)) throw new Error('RAW_PAGES_RETENTION_DAYS is not a positive number');
  if (!isPositive(maxGb)) throw new Error('RAW_PAGES_MAX_GB is not a positive number');

  const client = connectionTo(config);
  const database = client.db(config.database);
  const pages = database.collection<RawPageRecord>(config.collection);
  return new RawPageStore(pages, database, config, () => client.close());
}

function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function connectionTo({ url, user, password, connectTimeoutMs, socketTimeoutMs }: MongoConfig): MongoClient {
  try {
    return new MongoClient(url, {
      auth: { username: user, password },
      serverSelectionTimeoutMS: connectTimeoutMs,
      connectTimeoutMS: connectTimeoutMs,
      socketTimeoutMS: socketTimeoutMs,
      writeConcern: { w: 1, journal: true },
    });
  } catch {
    throw new Error('MONGODB_URL is not a usable MongoDB URL');
  }
}
