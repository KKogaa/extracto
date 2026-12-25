import type { TursoHomeStore } from '../turso/home-store';
import type { TursoProductStore } from '../turso/product-store';
import type { FetchResult } from '../types';
import type { Rejection } from '../types/rejection.types';
import { logJobOutcome, type JobOutcome } from './outcome-log';
import { ProductExtractorService } from './product-extractor.service';
import { normalizeProducts } from './product-normalizer';
import { RealEstateExtractorService } from './real-estate-extractor.service';

interface CleanRecords {
  kind: 'records';
  rejections: Rejection[];
  save: (observedAt: Date) => Promise<number>;
}

interface NoRecords extends Pick<JobOutcome, 'state' | 'reason' | 'rejections'> {
  kind: 'none';
}

type Reading = CleanRecords | NoRecords;

export class JobOutcomeService {
  private productExtractor = new ProductExtractorService();
  private realEstateExtractor = new RealEstateExtractorService();

  constructor(
    private readonly productStore: Pick<TursoProductStore, 'saveProducts'>,
    private readonly homeStore: Pick<TursoHomeStore, 'saveListings'>
  ) {}

  async recordFetched(result: FetchResult): Promise<void> {
    const reading = this.readRecords(result);
    const { rejections } = reading;
    const job = { jobId: result.jobId, url: result.url, statusCode: result.statusCode ?? null, rejections };

    if (reading.kind === 'none') {
      logJobOutcome({ ...job, state: reading.state, reason: reading.reason, saved: 0 });
      return;
    }

    try {
      const saved = await reading.save(new Date(result.fetchedAt));
      logJobOutcome({ ...job, state: 'completed', reason: null, saved });
    } catch (error) {
      logJobOutcome({ ...job, state: 'failed', reason: `Step storage failed: ${messageOf(error)}`, saved: 0 });
      throw error;
    }
  }

  recordFailure(jobId: string, url: string, reason: string, statusCode?: number): void {
    logJobOutcome({ jobId, url, state: 'failed', reason, statusCode: statusCode ?? null, saved: 0, rejections: [] });
  }

  private readRecords(result: FetchResult): Reading {
    try {
      return this.realEstateExtractor.isRealEstateSite(result.url)
        ? this.readListings(result)
        : this.readProducts(result);
    } catch (error) {
      console.error(`Failed to extract the records of job ${result.jobId}:`, error);
      return { kind: 'none', state: 'failed', reason: `Step extraction failed: ${messageOf(error)}`, rejections: [] };
    }
  }

  private readProducts({ extractedData, url, jobId }: FetchResult): Reading {
    if (!extractedData || Object.keys(extractedData).length === 0) {
      const cause = 'the job saved no data';
      return url.includes('falabella.com')
        ? needsReview(cause)
        : { kind: 'none', state: 'completed', reason: cause, rejections: [] };
    }

    const extraction = this.productExtractor.extractProducts(this.prepareDataForExtraction(extractedData), url, jobId);
    const { products, rejections } = normalizeProducts(extraction.products);

    return products.length === 0
      ? needsReview(extraction.metadata.errors?.join('; ') ?? 'no products in the saved data', rejections)
      : { kind: 'records', rejections, save: (observedAt) => this.productStore.saveProducts(products, observedAt) };
  }

  private readListings({ html, url }: FetchResult): Reading {
    const { listings, rejections, metadata } = this.realEstateExtractor.extractListings(html, url);

    return listings.length === 0
      ? needsReview(metadata.errors?.join('; ') ?? 'no listings on the page', rejections)
      : { kind: 'records', rejections, save: (observedAt) => this.homeStore.saveListings(listings, observedAt) };
  }

  private prepareDataForExtraction(extractedData: Record<string, any>): any {
    const possibleKeys = ['productData', 'nextData', 'data', 'products'];
    
    for (const key of possibleKeys) {
      if (extractedData[key]) {
        const value = extractedData[key];
        
        if (typeof value === 'string') {
          try {
            console.log(`[DEBUG] Parsing ${key} as JSON (length: ${value.length})`);
            const parsed = JSON.parse(value);
            console.log(`[DEBUG] Successfully parsed ${key}`);
            return parsed;
          } catch {
            console.log(`[DEBUG] Failed to parse ${key} as JSON`);
            continue;
          }
        } else if (typeof value === 'object' && value !== null) {
          console.log(`[DEBUG] Using ${key} as object`);
          return value;
        }
      }
    }
    
    console.log(`[DEBUG] No known data keys found, using extractedData as-is`);
    return extractedData;
  }
}

function needsReview(emptyCause: string, rejections: Rejection[] = []): NoRecords {
  const rejected = rejections.map(({ reason, count }) => `${count} with ${reason}`).join(', ');
  const cause = rejected ? `every listing was rejected (${rejected})` : emptyCause;
  return { kind: 'none', state: 'needs_review', reason: `No listings extracted: ${cause}`, rejections };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
