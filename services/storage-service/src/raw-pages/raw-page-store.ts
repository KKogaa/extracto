import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Binary } from 'mongodb';
import type { AdvertPage, CollectionPage, FetchResult, PageRequest, StoredJob } from '../types';

const PROCESSED_STATES = ['completed', 'needs_review', 'failed'] as const;
const PENDING_STATES = ['waiting', 'reprocess'] as const;
const STATES = [...PENDING_STATES, ...PROCESSED_STATES] as const;
const SECONDS_PER_DAY = 24 * 60 * 60;
const BYTES_PER_GB = 1000 ** 3;

export type PendingState = (typeof PENDING_STATES)[number];
export type ProcessedState = (typeof PROCESSED_STATES)[number];

export interface ReprocessCount {
  state: ProcessedState;
  parserVersion: number | null;
  count: number;
}

export interface ReprocessResult {
  counts: ReprocessCount[];
  marked: number;
}

export interface ReprocessFilter {
  url: { $regex: string; $options: 'i' };
  state: { $in: readonly ProcessedState[] };
  compressedSize: { $lte: number };
  advert: null | { $exists: true; $ne: null };
  parserVersion?: { $lt: number };
}

type SizePipeline = [
  { $match: PagesWithContent<RawPageRecord['state']> },
  { $group: { _id: null; bytes: { $sum: '$compressedSize' } } },
];

type CountPipeline = [
  { $match: ReprocessFilter },
  {
    $group: {
      _id: { state: '$state'; parserVersion: { $ifNull: ['$parserVersion', null] } };
      count: { $sum: 1 };
    };
  },
];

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
  nextPages?: PageRequest[];
  advert?: AdvertPage | null;
  fetchedAt: Date;
  storedAt: Date;
  compressedSize: number;
  content?: Binary;
  state: (typeof STATES)[number];
  reason?: string | null;
  parserVersion?: number | null;
  processedAt?: Date;
}

type IndexKeys =
  | { state: 1; fetchedAt: 1; _id: 1 }
  | { state: 1; storedAt: 1; compressedSize: 1 }
  | { storedAt: 1 }
  | { 'collection.search': 1; 'collection.startedAt': 1; 'collection.page': 1 };

type CountFilter =
  | { state: 'waiting'; fetchedAt: { $lt: Date } }
  | { 'collection.search': string; 'collection.startedAt': string; 'collection.page': number };

interface PagesWithContent<State> {
  state: { $in: readonly State[] };
  compressedSize: { $lte: number };
}

export interface NewestFilter {
  url: { $regex: string; $options: 'i' };
  state: { $in: readonly RawPageRecord['state'][] };
  compressedSize: { $lte: number };
  advert: null | { $exists: true; $ne: null };
}

export interface RawPageCollection {
  readonly collectionName: string;
  createIndex(keys: IndexKeys, options?: { expireAfterSeconds: number }): Promise<unknown>;
  updateOne(
    filter: { _id: string },
    update: { $setOnInsert: RawPageRecord } | { $set: Partial<RawPageRecord> },
    options?: { upsert: boolean }
  ): Promise<unknown>;
  updateMany(filter: ReprocessFilter, update: { $set: { state: 'reprocess' } }): Promise<{ modifiedCount: number }>;
  find(
    filter: { state: PendingState },
    options: { sort: { fetchedAt: 1; _id: 1 }; projection: { _id: 1 } }
  ): { toArray(): Promise<Pick<RawPageRecord, '_id'>[]> };
  find(
    filter: NewestFilter,
    options: { sort: { fetchedAt: -1; _id: -1 }; projection: { _id: 1 }; limit: number }
  ): { toArray(): Promise<Pick<RawPageRecord, '_id'>[]> };
  findOne(filter: { _id: string; state?: PendingState }): Promise<RawPageRecord | null>;
  countDocuments(filter: CountFilter): Promise<number>;
  findOneAndDelete(
    filter: PagesWithContent<ProcessedState>,
    options: { sort: { storedAt: 1 }; projection: { compressedSize: 1 } }
  ): Promise<Pick<RawPageRecord, 'compressedSize'> | null>;
  aggregate(pipeline: SizePipeline | CountPipeline): { toArray(): Promise<unknown[]> };
}

export interface RawPageDatabase {
  command(change: {
    collMod: string;
    index: { keyPattern: { storedAt: 1 }; expireAfterSeconds: number };
  }): Promise<unknown>;
}

export type WaitingPage = { job: StoredJob; compressedSize?: number } & (
  | { kind: 'readable'; result: FetchResult }
  | { kind: 'unreadable'; reason: string; statusCode?: number }
);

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
    await this.withinDeadline('index', () => this.pages.createIndex({ state: 1, fetchedAt: 1, _id: 1 }));
    await this.withinDeadline('index', () => this.pages.createIndex({ state: 1, storedAt: 1, compressedSize: 1 }));
    await this.withinDeadline('index', () =>
      this.pages.createIndex({ 'collection.search': 1, 'collection.startedAt': 1, 'collection.page': 1 })
    );
  }

  deleteOverLimit(): Promise<number> {
    const check = () => this.deleteExcess();
    const next = this.lastCheck.then(check, check);
    this.lastCheck = next;
    return next;
  }

  async save(
    result: FetchResult,
    collection?: CollectionPage,
    nextPages?: PageRequest[],
    advert?: AdvertPage
  ): Promise<void> {
    const { jobId, url, statusCode, fetchedAt, html, extractedData } = result;
    const content = await compress(JSON.stringify({ html, extractedData }));
    const record: RawPageRecord = {
      _id: jobId,
      url,
      statusCode: statusCode ?? null,
      collection: collection ?? null,
      ...(nextPages && nextPages.length > 0 ? { nextPages } : {}),
      ...(advert ? { advert } : {}),
      fetchedAt: new Date(fetchedAt),
      storedAt: new Date(),
      compressedSize: content.length,
      state: 'waiting',
      ...(content.length <= this.limits.maxContentBytes
        ? { content: new Binary(content) }
        : { reason: `The page is too large to store: ${content.length} bytes compressed` }),
    };

    await this.withinDeadline('save', () =>
      this.pages.updateOne({ _id: jobId }, { $setOnInsert: record }, { upsert: true })
    );
  }

  async saveFailure(job: StoredJob, reason: string, statusCode?: number): Promise<void> {
    const now = new Date();
    const record: RawPageRecord = {
      _id: job.jobId,
      url: job.url,
      statusCode: statusCode ?? null,
      collection: job.collection ?? null,
      ...(job.nextPages && job.nextPages.length > 0 ? { nextPages: job.nextPages } : {}),
      ...(job.advert ? { advert: job.advert } : {}),
      fetchedAt: now,
      storedAt: now,
      compressedSize: this.limits.maxContentBytes + 1,
      state: 'waiting',
      reason,
    };

    await this.withinDeadline('save', () =>
      this.pages.updateOne({ _id: job.jobId }, { $setOnInsert: record }, { upsert: true })
    );
  }

  async hasPageOf({ search, startedAt, page }: CollectionPage): Promise<boolean> {
    const count = await this.withinDeadline('lookup', () =>
      this.pages.countDocuments({
        'collection.search': search,
        'collection.startedAt': startedAt,
        'collection.page': page,
      })
    );
    return count > 0;
  }

  async waitingJobIds(state: PendingState = 'waiting'): Promise<string[]> {
    const oldestFirst = { sort: { fetchedAt: 1, _id: 1 }, projection: { _id: 1 } } as const;
    const records = await this.withinDeadline('list', () => this.pages.find({ state }, oldestFirst).toArray());
    return records.map(({ _id }) => _id);
  }

  async waitingPage(jobId: string, state: PendingState = 'waiting'): Promise<WaitingPage | null> {
    const record = await this.withinDeadline('read', () => this.pages.findOne({ _id: jobId, state }));
    return record && toWaitingPage(record);
  }

  async *newest(domain: string, limit: number, options: { advert?: boolean } = {}): AsyncGenerator<WaitingPage> {
    if (!Number.isInteger(limit) || limit <= 0) return;
    const filter: NewestFilter = {
      url: { $regex: siteUrlPattern(domain), $options: 'i' },
      state: { $in: STATES },
      compressedSize: { $lte: this.limits.maxContentBytes },
      advert: options.advert ? { $exists: true, $ne: null } : null,
    };
    const ids = await this.withinDeadline('list newest', () =>
      this.pages.find(filter, { sort: { fetchedAt: -1, _id: -1 }, projection: { _id: 1 }, limit }).toArray()
    );
    for (const { _id } of ids) {
      const record = await this.withinDeadline('read', () => this.pages.findOne({ _id }));
      if (record) {
        const page = await toWaitingPage(record);
        yield { ...page, compressedSize: record.compressedSize };
      }
    }
  }

  countWaiting(fetchedBefore: Date): Promise<number> {
    return this.withinDeadline('count', () =>
      this.pages.countDocuments({ state: 'waiting', fetchedAt: { $lt: fetchedBefore } })
    );
  }

  async recordOutcome(jobId: string, { state, reason, parserVersion }: PageOutcome): Promise<void> {
    const outcome = { state, reason, parserVersion, processedAt: new Date() };
    await this.withinDeadline('outcome', () => this.pages.updateOne({ _id: jobId }, { $set: outcome }));
  }

  async previewReprocess(
    site: string,
    currentVersion: number,
    all: boolean,
    options: { advert?: boolean } = {}
  ): Promise<ReprocessCount[]> {
    return this.countForReprocess(this.reprocessFilter(site, currentVersion, all, options.advert));
  }

  async markForReprocess(
    site: string,
    currentVersion: number,
    all: boolean,
    options: { advert?: boolean } = {}
  ): Promise<ReprocessResult> {
    const filter = this.reprocessFilter(site, currentVersion, all, options.advert);
    const counts = await this.countForReprocess(filter);
    if (counts.length === 0) return { counts, marked: 0 };

    const { modifiedCount } = await this.withinDeadline('reprocess mark', () =>
      this.pages.updateMany(filter, { $set: { state: 'reprocess' } })
    );
    return { counts, marked: modifiedCount };
  }

  private async countForReprocess(filter: ReprocessFilter): Promise<ReprocessCount[]> {
    const rows = await this.withinDeadline('reprocess count', () =>
      this.pages
        .aggregate([
          { $match: filter },
          {
            $group: {
              _id: { state: '$state', parserVersion: { $ifNull: ['$parserVersion', null] } },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray()
    );
    return rows.map(readCountRow).sort(byStateAndVersion);
  }

  private reprocessFilter(site: string, currentVersion: number, all: boolean, advert = false): ReprocessFilter {
    return {
      url: { $regex: siteUrlPattern(site), $options: 'i' },
      state: { $in: PROCESSED_STATES },
      compressedSize: { $lte: this.limits.maxContentBytes },
      advert: advert ? { $exists: true, $ne: null } : null,
      ...(all ? {} : { parserVersion: { $lt: currentVersion } }),
    };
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
    return total && typeof total === 'object' && 'bytes' in total && typeof total.bytes === 'number'
      ? total.bytes
      : 0;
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
  const { _id: jobId, url, fetchedAt, content } = record;
  const statusCode = record.statusCode ?? undefined;
  const job: StoredJob = {
    jobId,
    url,
    collection: record.collection ?? undefined,
    ...(record.nextPages && record.nextPages.length > 0 ? { nextPages: record.nextPages } : {}),
    ...(record.advert ? { advert: record.advert } : {}),
  };
  if (!content) {
    return { kind: 'unreadable', job, statusCode, reason: record.reason ?? 'The stored page holds no content' };
  }

  try {
    const { html, extractedData } = JSON.parse((await decompress(content.value())).toString('utf-8'));
    return { kind: 'readable', job, result: { jobId, url, statusCode, fetchedAt, html, extractedData } };
  } catch (error) {
    return { kind: 'unreadable', job, statusCode, reason: `The stored page can't be read: ${kindOf(error)}` };
  }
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

function readCountRow(row: unknown): ReprocessCount {
  if (!row || typeof row !== 'object' || !('_id' in row) || !('count' in row)) {
    throw new Error('Unexpected reprocess count row');
  }
  const { _id: id, count } = row;
  if (!id || typeof id !== 'object' || !('state' in id) || !('parserVersion' in id) || typeof count !== 'number') {
    throw new Error('Unexpected reprocess count row');
  }
  const state = PROCESSED_STATES.find((known) => known === id.state);
  const parserVersion = typeof id.parserVersion === 'number' ? id.parserVersion : null;
  if (!state) throw new Error('Unexpected reprocess count state');
  return { state, parserVersion, count };
}

function siteUrlPattern(domain: string): string {
  const escaped = domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `^https?://([^/?#@]*\\.)?${escaped}([:/?#]|$)`;
}

function byStateAndVersion(a: ReprocessCount, b: ReprocessCount): number {
  const stateDiff = PROCESSED_STATES.indexOf(a.state) - PROCESSED_STATES.indexOf(b.state);
  if (stateDiff !== 0) return stateDiff;
  if (a.parserVersion === b.parserVersion) return 0;
  if (a.parserVersion === null) return -1;
  if (b.parserVersion === null) return 1;
  return a.parserVersion - b.parserVersion;
}
