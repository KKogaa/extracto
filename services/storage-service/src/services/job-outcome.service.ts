import type { PageOutcome } from '../raw-pages/raw-page-store';
import type { PageReading, TursoCollectionStore } from '../turso/collection-store';
import type { TursoHomeStore } from '../turso/home-store';
import type { TursoProductStore } from '../turso/product-store';
import type { CollectionPage, FetchResult, StoredJob } from '../types';
import type { ListingKey } from '../types/real-estate.types';
import type { Rejection } from '../types/rejection.types';
import type { RejectionReason } from './listing-normalizer';
import { hasNextPage, isFirstPageAddress, isPageOfSearch } from './next-page';
import { logJobOutcome, type JobOutcome } from './outcome-log';
import { ProductExtractorService } from './product-extractor.service';
import { normalizeProducts } from './product-normalizer';
import { RealEstateExtractorService } from './real-estate-extractor.service';

const FIRST_PAGE = 1;
const NOT_FOUND = 404;

type PageListings = Omit<PageReading, 'hasNextPage'>;

const UNIDENTIFIED_LISTING: ReadonlySet<string> = new Set<RejectionReason>(['no stable id', 'no link of its own']);

interface CleanRecords {
  kind: 'records';
  state: 'completed' | 'needs_review';
  reason: string | null;
  parserVersion: number | null;
  rejections: Rejection[];
  save: (observedAt: Date) => Promise<number>;
  page?: PageListings;
}

interface NoRecords extends Pick<JobOutcome, 'state' | 'reason' | 'rejections'> {
  kind: 'none';
  parserVersion: number | null;
  page?: PageListings;
}

type Reading = CleanRecords | NoRecords;

type WriteMode = 'save' | 'correct';

export class JobOutcomeService {
  private productExtractor = new ProductExtractorService();
  private realEstateExtractor = new RealEstateExtractorService();

  constructor(
    private readonly productStore: Pick<TursoProductStore, 'saveProducts' | 'correctProducts'>,
    private readonly homeStore: Pick<TursoHomeStore, 'saveListings' | 'correctListings'>,
    private readonly collectionStore: Pick<TursoCollectionStore, 'recordPage'>
  ) {}

  async recordFetched(result: FetchResult, collection?: CollectionPage): Promise<PageOutcome> {
    const reading = this.checkAskedPage(result.url, this.readRecords(result, 'save'), collection);
    const outcome = await this.storeRecords(result, reading);
    if (collection) {
      await this.recordPage(collection, this.readPage(result, reading, collection), new Date(result.fetchedAt));
    }
    return outcome;
  }

  async recordReprocessed(result: FetchResult, collection?: CollectionPage): Promise<PageOutcome> {
    const reading = this.checkAskedPage(result.url, this.readRecords(result, 'correct'), collection);
    return this.storeRecords(result, reading);
  }

  async recordFailure({ jobId, url, collection }: StoredJob, reason: string, statusCode?: number): Promise<void> {
    logJobOutcome({ jobId, url, state: 'failed', reason, statusCode: statusCode ?? null, saved: 0, rejections: [] });
    if (!collection) return;

    const isPastTheLastPage = statusCode === NOT_FOUND && collection.page > FIRST_PAGE;
    await this.recordPage(collection, pageWithoutListings(isPastTheLastPage ? null : reason), new Date());
  }

  private async storeRecords(result: FetchResult, reading: Reading): Promise<PageOutcome> {
    const { reason, rejections, parserVersion } = reading;
    const job = { jobId: result.jobId, url: result.url, statusCode: result.statusCode ?? null, rejections };

    if (reading.kind === 'none') {
      logJobOutcome({ ...job, state: reading.state, reason, saved: 0 });
      return { state: reading.state, reason, parserVersion };
    }

    try {
      const saved = await reading.save(new Date(result.fetchedAt));
      logJobOutcome({ ...job, state: reading.state, reason, saved });
      return { state: reading.state, reason, parserVersion };
    } catch (error) {
      logJobOutcome({ ...job, state: 'failed', reason: `Step storage failed: ${messageOf(error)}`, saved: 0 });
      throw error;
    }
  }

  private async recordPage(collection: CollectionPage, reading: PageReading, observedAt: Date): Promise<void> {
    if (!this.realEstateExtractor.isRealEstateSite(collection.search)) return;
    await this.collectionStore.recordPage(collection, reading, observedAt);
  }

  private readPage({ html, url }: FetchResult, reading: Reading, collection: CollectionPage): PageReading {
    const { search, page, pages, pageParam } = collection;
    if (!reading.page || !this.isSameSite(url, search)) return pageWithoutListings('the page left the site of the search');
    if (!isPageOfSearch(url, search, pageParam)) return pageWithoutListings('the page left the search');

    const isUsable = reading.page.problem === null;
    return { ...reading.page, hasNextPage: isUsable && hasNextPage(html, url, page, pages > 1 ? pageParam : undefined) };
  }

  private checkAskedPage(url: string, reading: Reading, collection?: CollectionPage): Reading {
    if (!collection || !reading.page || reading.state === 'failed') return reading;

    const { search, page, pageParam } = collection;
    const endedAtFirstPage =
      page > FIRST_PAGE &&
      this.isSameSite(url, search) &&
      isPageOfSearch(url, search, pageParam) &&
      isFirstPageAddress(url, pageParam);
    if (!endedAtFirstPage) return reading;

    const reason = `page ${page} ended at page ${FIRST_PAGE}`;
    return { ...reading, state: 'needs_review', reason, page: { ...reading.page, problem: reason } };
  }

  private isSameSite(url: string, search: string): boolean {
    return this.realEstateExtractor.realEstateSiteOf(url) === this.realEstateExtractor.realEstateSiteOf(search);
  }

  private readRecords(result: FetchResult, mode: WriteMode): Reading {
    try {
      return this.realEstateExtractor.isRealEstateSite(result.url)
        ? this.readListings(result, mode)
        : this.readProducts(result, mode);
    } catch (error) {
      console.error(`Failed to extract the records of job ${result.jobId}:`, error);
      const reason = `Step extraction failed: ${messageOf(error)}`;
      return { kind: 'none', state: 'failed', reason, rejections: [], parserVersion: null, page: pageWithoutListings(reason) };
    }
  }

  private readProducts({ extractedData, url, jobId }: FetchResult, mode: WriteMode): Reading {
    if (!extractedData || Object.keys(extractedData).length === 0) {
      const cause = 'the job saved no data';
      return url.includes('falabella.com')
        ? needsReview(cause, null)
        : { kind: 'none', state: 'completed', reason: cause, rejections: [], parserVersion: null };
    }

    const extraction = this.productExtractor.extractProducts(this.prepareDataForExtraction(extractedData), url, jobId);
    const { errors, parserVersion } = extraction.metadata;
    const { products, rejections } = normalizeProducts(extraction.products);

    return products.length === 0
      ? needsReview(errors?.join('; ') ?? 'no products in the saved data', parserVersion, rejections)
      : {
          kind: 'records',
          state: 'completed',
          reason: null,
          parserVersion,
          rejections,
          save: (observedAt) =>
            mode === 'correct'
              ? this.productStore.correctProducts(products, observedAt)
              : this.productStore.saveProducts(products, observedAt),
        };
  }

  private readListings({ html, url }: FetchResult, mode: WriteMode): Reading {
    const { listings, rejections, unread, metadata } = this.realEstateExtractor.extractListings(html, url);
    const errors = metadata.errors?.join('; ');
    const unidentified = rejections.find(({ reason }) => UNIDENTIFIED_LISTING.has(reason));
    const page: PageListings = {
      problem: errors ?? (unidentified ? `${unidentified.count} listings with ${unidentified.reason}` : null),
      listings: [...listings.map(({ domain, listingId }): ListingKey => [domain, listingId]), ...unread],
      unread,
    };

    return listings.length === 0
      ? { ...needsReview(errors ?? 'no listings on the page', metadata.parserVersion, rejections), page }
      : {
          kind: 'records',
          state: 'completed',
          reason: errors ?? null,
          parserVersion: metadata.parserVersion,
          rejections,
          page,
          save: (observedAt) =>
            mode === 'correct'
              ? this.homeStore.correctListings(listings, observedAt)
              : this.homeStore.saveListings(listings, observedAt),
        };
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

function needsReview(emptyCause: string, parserVersion: number | null, rejections: Rejection[] = []): NoRecords {
  const rejected = rejections.map(({ reason, count }) => `${count} with ${reason}`).join(', ');
  const cause = rejected ? `every listing was rejected (${rejected})` : emptyCause;
  return { kind: 'none', state: 'needs_review', reason: `No listings extracted: ${cause}`, rejections, parserVersion };
}

function pageWithoutListings(problem: string | null): PageReading {
  return { problem, listings: [], unread: [], hasNextPage: false };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
