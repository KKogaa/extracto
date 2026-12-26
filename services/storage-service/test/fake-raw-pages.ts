import assert from 'node:assert/strict';
import { BSON } from 'mongodb';
import type { RawPageCollection, RawPageDatabase, RawPageRecord } from '../src/raw-pages/raw-page-store';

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
    find: ({ state }) => ({
      async toArray() {
        const matches = [...documents.values()].map(read).filter((record) => record.state === state);
        return matches.sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime()).map(({ _id }) => ({ _id }));
      },
    }),
    async findOne({ _id, state }) {
      const stored = documents.get(_id);
      const record = stored && read(stored);
      return record?.state === state ? record : null;
    },
    async countDocuments({ state, fetchedAt }) {
      const records = [...documents.values()].map(read);
      return records.filter((record) => record.state === state && record.fetchedAt < fetchedAt.$lt).length;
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
    aggregate: ([{ $match: { state, compressedSize } }]) => ({
      async toArray() {
        const sizes = [...documents.values()]
          .map(read)
          .filter((record) => state.$in.includes(record.state) && record.compressedSize <= compressedSize.$lte)
          .map((record) => record.compressedSize);
        return sizes.length ? [{ bytes: sizes.reduce((sum, size) => sum + size) }] : [];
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
