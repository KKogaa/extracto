import assert from 'node:assert/strict';
import { BSON } from 'mongodb';
import type {
  NewestFilter,
  PendingState,
  ProcessedState,
  RawPageCollection,
  RawPageDatabase,
  RawPageRecord,
  ReprocessFilter,
} from '../src/raw-pages/raw-page-store';

export const LIMITS = { deadlineMs: 9_000, maxContentBytes: 15 * 1024 * 1024, retentionDays: 14, maxGb: 10 };

export const mongoError = (codeName: string) =>
  Object.assign(new Error('invented-user:invented-password@invented-host refused'), {
    name: 'MongoServerError',
    codeName,
  });

export function fakeCollection() {
  const documents = new Map<string, Uint8Array>();
  const indexes = new Map<string, number | undefined>();
  const read = (bytes: Uint8Array) => BSON.deserialize(bytes) as RawPageRecord;
  const write = (record: RawPageRecord) => {
    const bytes = BSON.serialize(record);
    assert.ok(bytes.length <= 16 * 1024 * 1024, 'document too large for MongoDB');
    documents.set(record._id, bytes);
  };
  const pages: RawPageCollection = {
    collectionName: 'raw_pages',
    async createIndex(keys, options) {
      const name = Object.keys(keys).join();
      const expiry = options?.expireAfterSeconds;
      if (indexes.has(name) && indexes.get(name) !== expiry) throw mongoError('IndexOptionsConflict');
      indexes.set(name, expiry);
    },
    async updateOne({ _id }, update, options) {
      const stored = documents.get(_id);
      if ('$set' in update) {
        if (stored) write({ ...read(stored), ...update.$set });
      } else if (!stored && options?.upsert) {
        write(update.$setOnInsert);
      }
    },
    async updateMany(filter, { $set }) {
      let modifiedCount = 0;
      for (const record of [...documents.values()].map(read)) {
        if (!matchesReprocess(record, filter)) continue;
        write({ ...record, ...$set });
        modifiedCount++;
      }
      return { modifiedCount };
    },
    find(
      filter: { state: PendingState } | NewestFilter,
      options:
        | { sort: { fetchedAt: 1; _id: 1 }; projection: { _id: 1 } }
        | { sort: { fetchedAt: -1; _id: -1 }; projection: { _id: 1 }; limit: number }
    ) {
      return {
        async toArray() {
          const all = [...documents.values()].map(read);
          if ('url' in filter) {
            const limit = (options as { limit: number }).limit;
            return all
              .filter((record) => matchesNewest(record, filter))
              .sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime() || b._id.localeCompare(a._id))
              .slice(0, limit)
              .map(({ _id }) => ({ _id }));
          }
          return all
            .filter((record) => record.state === filter.state)
            .sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime() || a._id.localeCompare(b._id))
            .map(({ _id }) => ({ _id }));
        },
      };
    },
    async findOne({ _id, state }) {
      const stored = documents.get(_id);
      const record = stored && read(stored);
      if (!record) return null;
      return state === undefined || record.state === state ? record : null;
    },
    async countDocuments(filter) {
      const records = [...documents.values()].map(read);
      if ('state' in filter) {
        return records.filter((record) => record.state === filter.state && record.fetchedAt < filter.fetchedAt.$lt)
          .length;
      }
      return records.filter(
        (record) =>
          record.collection?.search === filter['collection.search'] &&
          record.collection?.startedAt === filter['collection.startedAt'] &&
          record.collection?.page === filter['collection.page']
      ).length;
    },
    async findOneAndDelete({ state, compressedSize }) {
      const [oldest] = [...documents.values()]
        .map(read)
        .filter((record) => state.$in.some((wanted) => wanted === record.state))
        .filter((record) => record.compressedSize <= compressedSize.$lte)
        .sort((a, b) => a.storedAt.getTime() - b.storedAt.getTime());
      if (oldest) documents.delete(oldest._id);
      return oldest ?? null;
    },
    aggregate: ([{ $match }, group]) => ({
      async toArray() {
        const records = [...documents.values()].map(read);
        if (group.$group._id === null) {
          const sizes = records
            .filter(
              (record) =>
                ($match.state.$in as readonly string[]).includes(record.state) &&
                record.compressedSize <= $match.compressedSize.$lte
            )
            .map((record) => record.compressedSize);
          return sizes.length ? [{ bytes: sizes.reduce((sum, size) => sum + size) }] : [];
        }

        const counts = new Map<string, { state: ProcessedState; parserVersion: number | null; count: number }>();
        for (const record of records) {
          if (!matchesReprocess(record, $match as ReprocessFilter)) continue;
          const parserVersion = record.parserVersion ?? null;
          const key = `${record.state}:${parserVersion}`;
          const current = counts.get(key) ?? { state: record.state as ProcessedState, parserVersion, count: 0 };
          counts.set(key, { ...current, count: current.count + 1 });
        }
        return [...counts.values()].map(({ state, parserVersion, count }) => ({
          _id: { state, parserVersion },
          count,
        }));
      },
    }),
  };
  const database: RawPageDatabase = {
    async command({ collMod, index }) {
      const name = Object.keys(index.keyPattern).join();
      assert.equal(collMod, pages.collectionName);
      assert.ok(indexes.has(name), 'collMod needs an index that exists');
      indexes.set(name, index.expireAfterSeconds);
    },
  };
  return { pages, database, indexes, records: () => [...documents.values()].map(read) };
}

function matchesNewest(record: RawPageRecord, filter: NewestFilter): boolean {
  if (!new RegExp(filter.url.$regex, filter.url.$options).test(record.url)) return false;
  if (!filter.state.$in.some((state) => state === record.state)) return false;
  if (record.compressedSize > filter.compressedSize.$lte) return false;
  if (filter.advert === null) return record.advert == null;
  return record.advert != null;
}

function matchesReprocess(record: RawPageRecord, filter: ReprocessFilter): boolean {
  if (!new RegExp(filter.url.$regex, filter.url.$options).test(record.url)) return false;
  if (!filter.state.$in.some((state) => state === record.state)) return false;
  if (record.compressedSize > filter.compressedSize.$lte) return false;
  if (filter.advert === null && record.advert != null) return false;
  if (filter.advert !== null && record.advert == null) return false;
  if (filter.parserVersion) {
    return typeof record.parserVersion === 'number' && record.parserVersion < filter.parserVersion.$lt;
  }
  return true;
}
