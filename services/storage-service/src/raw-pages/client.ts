import { MongoClient } from 'mongodb';
import { RawPageRecord, RawPageStore } from './raw-page-store';

export interface MongoConfig {
  url: string;
  user: string;
  password: string;
}

const DATABASE = 'extracto';
const COLLECTION = 'raw_pages';
const CONNECT_TIMEOUT_MS = 5_000;
const SOCKET_TIMEOUT_MS = 9_000;

export function createRawPageStore({ url, user, password }: MongoConfig): RawPageStore {
  if (!url) throw new Error('MONGODB_URL is not set');
  if (!user) throw new Error('MONGODB_USER is not set');
  if (!password) throw new Error('MONGODB_PASSWORD is not set');

  const client = connectionTo(url, user, password);
  return new RawPageStore(client.db(DATABASE).collection<RawPageRecord>(COLLECTION), () => client.close());
}

function connectionTo(url: string, username: string, password: string): MongoClient {
  try {
    return new MongoClient(url, {
      auth: { username, password },
      serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
      connectTimeoutMS: CONNECT_TIMEOUT_MS,
      socketTimeoutMS: SOCKET_TIMEOUT_MS,
    });
  } catch {
    throw new Error('MONGODB_URL is not a usable MongoDB URL');
  }
}
