import { MongoClient, Db, Collection } from 'mongodb';
import { CONFIG } from '../config';
import type { FetchResult, JobState, StoredResult } from '../types';

export class StorageService {
  private client: MongoClient;
  private db: Db | null = null;
  private collection: Collection<StoredResult> | null = null;

  constructor() {
    this.client = new MongoClient(CONFIG.mongodb.uri);
  }

  private extractDomain(url: string): string {
    try {
      const urlObj = new URL(url);
      const hostname = urlObj.hostname;

      const withoutWww = hostname.replace(/^www\./, '');

      const parts = withoutWww.split('.');

      const commonSLDs = new Set(['com', 'co', 'org', 'net', 'gov', 'edu', 'ac']);

      if (parts.length >= 3) {
        const secondToLast = parts[parts.length - 2];
        if (commonSLDs.has(secondToLast)) {
          return parts[parts.length - 3];
        } else {
          return parts[parts.length - 2];
        }
      } else if (parts.length === 2) {
        return parts[0];
      }

      return parts[0];
    } catch (error) {
      console.error('Failed to extract domain from URL:', url, error);
      return 'unknown';
    }
  }

  async connect(): Promise<void> {
    try {
      await this.client.connect();
      this.db = this.client.db(CONFIG.mongodb.database);
      this.collection = this.db.collection<StoredResult>('scrape_jobs');

      await this.createIndexes();

      console.log(`Connected to MongoDB: ${CONFIG.mongodb.database}`);
    } catch (error) {
      console.error('Failed to connect to MongoDB:', error);
      throw error;
    }
  }

  private async createIndexes(): Promise<void> {
    if (!this.collection) return;

    try {
      await this.collection.createIndex({ jobId: 1 }, { unique: true });
      await this.collection.createIndex({ url: 1 });
      await this.collection.createIndex({ fetchedAt: -1 });
      await this.collection.createIndex({ storedAt: -1 });
      await this.collection.createIndex({ state: 1 });
      await this.collection.createIndex({ domain: 1 });
      await this.collection.createIndex({ domain: 1, state: 1 });
      console.log('MongoDB indexes created');
    } catch (error) {
      console.error('Failed to create indexes:', error);
    }
  }

  async saveResult(
    result: FetchResult,
    state: JobState = 'completed',
    failureReason?: string
  ): Promise<void> {
    if (!this.collection) {
      throw new Error('MongoDB not connected. Call connect() first.');
    }

    try {
      const domain = this.extractDomain(result.url);

      const storedResult: StoredResult = {
        ...result,
        storedAt: new Date(),
        state,
        domain,
        ...(failureReason && { failureReason }),
      };

      await this.collection.updateOne(
        { jobId: result.jobId },
        { $set: storedResult },
        { upsert: true }
      );

      console.log(
        `Saved result for job ${result.jobId} to MongoDB (state: ${state}, domain: ${domain})`
      );
    } catch (error) {
      console.error(`Failed to save result for job ${result.jobId}:`, error);
      throw error;
    }
  }

  async getResult(jobId: string): Promise<StoredResult | null> {
    if (!this.collection) {
      throw new Error('MongoDB not connected. Call connect() first.');
    }

    return this.collection.findOne({ jobId });
  }

  async getStats(): Promise<{
    totalJobs: number;
    completedJobs: number;
    failedJobs: number;
    needsReviewJobs: number;
    byDomain: Record<string, { total: number; completed: number; failed: number }>;
  }> {
    if (!this.collection) {
      throw new Error('MongoDB not connected. Call connect() first.');
    }

    const totalJobs = await this.collection.countDocuments();
    const completedJobs = await this.collection.countDocuments({ state: 'completed' });
    const failedJobs = await this.collection.countDocuments({ state: 'failed' });
    const needsReviewJobs = await this.collection.countDocuments({ state: 'needs_review' });

    const domainStats = await this.collection
      .aggregate([
        {
          $group: {
            _id: '$domain',
            total: { $sum: 1 },
            completed: {
              $sum: { $cond: [{ $eq: ['$state', 'completed'] }, 1, 0] },
            },
            failed: {
              $sum: { $cond: [{ $eq: ['$state', 'failed'] }, 1, 0] },
            },
          },
        },
      ])
      .toArray();

    const byDomain: Record<string, { total: number; completed: number; failed: number }> = {};
    domainStats.forEach((stat: any) => {
      byDomain[stat._id] = {
        total: stat.total,
        completed: stat.completed,
        failed: stat.failed,
      };
    });

    return { totalJobs, completedJobs, failedJobs, needsReviewJobs, byDomain };
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.db = null;
      this.collection = null;
      console.log('MongoDB connection closed');
    }
  }
}
