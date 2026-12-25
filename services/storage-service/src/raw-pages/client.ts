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
  const { url, user, password } = config;
  if (!url) throw new Error('MONGODB_URL is not set');
  if (!user) throw new Error('MONGODB_USER is not set');
  if (!password) throw new Error('MONGODB_PASSWORD is not set');

  const client = connectionTo(config);
  const pages = client.db(config.database).collection<RawPageRecord>(config.collection);
  return new RawPageStore(pages, config, () => client.close());
}

function connectionTo({ url, user, password, connectTimeoutMs, socketTimeoutMs }: MongoConfig): MongoClient {
  try {
    return new MongoClient(url, {
      auth: { username: user, password },
      serverSelectionTimeoutMS: connectTimeoutMs,
      connectTimeoutMS: connectTimeoutMs,
      socketTimeoutMS: socketTimeoutMs,
    });
  } catch {
    throw new Error('MONGODB_URL is not a usable MongoDB URL');
  }
}
