import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Binary } from 'mongodb';
import type { CollectionPage, FetchResult } from '../types';

const PROCESSED_STATES = ['completed', 'needs_review', 'failed'] as const;
const STATES = ['waiting', ...PROCESSED_STATES] as const;
const SECONDS_PER_DAY = 24 * 60 * 60;
const BYTES_PER_GB = 1000 ** 3;

export type ProcessedState = (typeof PROCESSED_STATES)[number];

export interface PageOutcome {
  state: ProcessedState;
  reason: string | null;
  parserVersion: number | null;
}

export interface RawPageRecord {
  _id: string;
  url: string;
  statusCode: number | null;
  collection: CollectionPage | null;
  fetchedAt: Date;
  storedAt: Date;
  compressedSize: number;
  content?: Binary;
  state: (typeof STATES)[number];
  reason?: string | null;
  parserVersion?: number | null;
  processedAt?: Date;
}

type IndexKeys = { state: 1; fetchedAt: 1 } | { state: 1; storedAt: 1; compressedSize: 1 } | { storedAt: 1 };

interface PagesWithContent<State> {
  state: { $in: readonly State[] };
  compressedSize: { $lte: number };
}

export interface RawPageCollection {
  readonly collectionName: string;
  createIndex(keys: IndexKeys, options?: { expireAfterSeconds: number }): Promise<unknown>;
  updateOne(
    filter: { _id: string },
    update: { $setOnInsert: RawPageRecord } | { $set: Partial<RawPageRecord> },
    options?: { upsert: boolean }
  ): Promise<unknown>;
  findOne(filter: { state: 'waiting' }, options: { sort: { fetchedAt: 1 } }): Promise<RawPageRecord | null>;
  findOneAndDelete(
    filter: PagesWithContent<ProcessedState>,
    options: { sort: { storedAt: 1 }; projection: { compressedSize: 1 } }
  ): Promise<Pick<RawPageRecord, 'compressedSize'> | null>;
  aggregate(
    pipeline: [
      { $match: PagesWithContent<RawPageRecord['state']> },
      { $group: { _id: null; bytes: { $sum: '$compressedSize' } } },
    ]
  ): { toArray(): Promise<{ bytes: number }[]> };
}

export interface RawPageDatabase {
  command(change: {
    collMod: string;
    index: { keyPattern: { storedAt: 1 }; expireAfterSeconds: number };
  }): Promise<unknown>;
}

export interface WaitingPage {
  result: FetchResult;
  collection?: CollectionPage;
}

export interface RawPageLimits {
  deadlineMs: number;
  maxContentBytes: number;
  retentionDays: number;
  maxGb: number;
}

class NoAnswerError extends Error {
  override name = 'no answer in time';
}

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export class RawPageStore {
  private full = false;
  private lastCheck: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly pages: RawPageCollection,
    private readonly database: RawPageDatabase,
    private readonly limits: RawPageLimits,
    readonly close: () => Promise<void> = async () => {}
  ) {}

  get isFull(): boolean {
    return this.full;
  }

  async prepare(): Promise<void> {
    await this.withinDeadline('expiry', () => this.setExpiry());
    await this.withinDeadline('index', () => this.pages.createIndex({ state: 1, fetchedAt: 1 }));
    await this.withinDeadline('index', () => this.pages.createIndex({ state: 1, storedAt: 1, compressedSize: 1 }));
  }

  deleteOverLimit(): Promise<number> {
    const check = () => this.deleteExcess();
    const next = this.lastCheck.then(check, check);
    this.lastCheck = next;
    return next;
  }

  async save(result: FetchResult, collection?: CollectionPage): Promise<void> {
    const { jobId, url, statusCode, fetchedAt, html, extractedData } = result;
    const content = await compress(JSON.stringify({ html, extractedData }));
    const record: RawPageRecord = {
      _id: jobId,
      url,
      statusCode: statusCode ?? null,
      collection: collection ?? null,
      fetchedAt: new Date(fetchedAt),
      storedAt: new Date(),
      compressedSize: content.length,
      ...(content.length <= this.limits.maxContentBytes
        ? { content: new Binary(content), state: 'waiting' }
        : { state: 'failed', reason: `The page is too large to store: ${content.length} bytes compressed` }),
    };

    await this.withinDeadline('save', () =>
      this.pages.updateOne({ _id: jobId }, { $setOnInsert: record }, { upsert: true })
    );
  }

  async nextWaiting(): Promise<WaitingPage | null> {
    const record = await this.withinDeadline('read', () =>
      this.pages.findOne({ state: 'waiting' }, { sort: { fetchedAt: 1 } })
    );
    return record && toWaitingPage(record);
  }

  async recordOutcome(jobId: string, { state, reason, parserVersion }: PageOutcome): Promise<void> {
    const outcome = { state, reason, parserVersion, processedAt: new Date() };
    await this.withinDeadline('outcome', () => this.pages.updateOne({ _id: jobId }, { $set: outcome }));
  }

  private async deleteExcess(): Promise<number> {
    const excess = (await this.contentBytes()) - this.limits.maxGb * BYTES_PER_GB;
    let freed = 0;
    let deleted = 0;
    for (; freed < excess; deleted++) {
      const page = await this.deleteOldestProcessed();
      if (!page) break;
      freed += page.compressedSize;
    }
    this.full = freed < excess;
    return deleted;
  }

  private async setExpiry(): Promise<void> {
    const expireAfterSeconds = Math.ceil(this.limits.retentionDays * SECONDS_PER_DAY);
    try {
      await this.pages.createIndex({ storedAt: 1 }, { expireAfterSeconds });
    } catch (error) {
      if (codeNameOf(error) !== 'IndexOptionsConflict') throw error;
      await this.database.command({
        collMod: this.pages.collectionName,
        index: { keyPattern: { storedAt: 1 }, expireAfterSeconds },
      });
    }
  }

  private async contentBytes(): Promise<number> {
    const [total] = await this.withinDeadline('size check', () =>
      this.pages
        .aggregate([
          { $match: this.withContent(STATES) },
          { $group: { _id: null, bytes: { $sum: '$compressedSize' } } },
        ])
        .toArray()
    );
    return total?.bytes ?? 0;
  }

  private deleteOldestProcessed(): Promise<Pick<RawPageRecord, 'compressedSize'> | null> {
    return this.withinDeadline('deletion', () =>
      this.pages.findOneAndDelete(this.withContent(PROCESSED_STATES), {
        sort: { storedAt: 1 },
        projection: { compressedSize: 1 },
      })
    );
  }

  private withContent<State>(states: readonly State[]): PagesWithContent<State> {
    return { state: { $in: states }, compressedSize: { $lte: this.limits.maxContentBytes } };
  }

  /**
   * The driver's messages name hosts and users, so only the error's kind is passed on, without the cause.
   */
  private async withinDeadline<T>(operation: string, call: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NoAnswerError()), this.limits.deadlineMs);
    });

    try {
      return await Promise.race([call(), deadline]);
    } catch (error) {
      throw new Error(`Raw page ${operation} failed: ${kindOf(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function toWaitingPage(record: RawPageRecord): Promise<WaitingPage> {
  const { _id: jobId, url, statusCode, collection, fetchedAt, content } = record;
  if (!content) throw new Error(`The waiting raw page of job ${jobId} holds no content`);

  const { html, extractedData } = JSON.parse((await decompress(content.value())).toString('utf-8'));
  return {
    result: { jobId, url, statusCode: statusCode ?? undefined, fetchedAt, html, extractedData },
    collection: collection ?? undefined,
  };
}

function kindOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const codeName = codeNameOf(error);
  return codeName ? `${error.name} ${codeName}` : error.name;
}

function codeNameOf(error: unknown): string | undefined {
  if (!(error instanceof Error && 'codeName' in error)) return undefined;
  return typeof error.codeName === 'string' ? error.codeName : undefined;
}
