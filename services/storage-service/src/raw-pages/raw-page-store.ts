import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Binary } from 'mongodb';
import type { CollectionPage, FetchResult } from '../types';

export type ProcessedState = 'completed' | 'needs_review' | 'failed';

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
  state: 'waiting' | ProcessedState;
  reason?: string | null;
  parserVersion?: number | null;
  processedAt?: Date;
}

export interface RawPageCollection {
  createIndex(keys: { state: 1; fetchedAt: 1 }): Promise<unknown>;
  updateOne(
    filter: { _id: string },
    update: { $setOnInsert: RawPageRecord } | { $set: Partial<RawPageRecord> },
    options?: { upsert: boolean }
  ): Promise<unknown>;
  findOne(filter: { state: 'waiting' }, options: { sort: { fetchedAt: 1 } }): Promise<RawPageRecord | null>;
}

export interface WaitingPage {
  result: FetchResult;
  collection?: CollectionPage;
}

export interface RawPageLimits {
  deadlineMs: number;
  maxContentBytes: number;
}

class NoAnswerError extends Error {
  override name = 'no answer in time';
}

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export class RawPageStore {
  constructor(
    private readonly pages: RawPageCollection,
    private readonly limits: RawPageLimits,
    readonly close: () => Promise<void> = async () => {}
  ) {}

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
    const record = await this.withinDeadline('read', async () => {
      await this.pages.createIndex({ state: 1, fetchedAt: 1 });
      return this.pages.findOne({ state: 'waiting' }, { sort: { fetchedAt: 1 } });
    });
    return record && toWaitingPage(record);
  }

  async recordOutcome(jobId: string, { state, reason, parserVersion }: PageOutcome): Promise<void> {
    const outcome = { state, reason, parserVersion, processedAt: new Date() };
    await this.withinDeadline('outcome', () => this.pages.updateOne({ _id: jobId }, { $set: outcome }));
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
  const { codeName } = error as { codeName?: unknown };
  return typeof codeName === 'string' ? `${error.name} ${codeName}` : error.name;
}
