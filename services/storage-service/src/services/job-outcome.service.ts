import type { PageOutcome } from '../raw-pages/raw-page-store';
import type { PageReading, RunDecisionInput, TursoCollectionStore } from '../turso/collection-store';
import type { TursoHomeStore } from '../turso/home-store';
import type { TursoProductStore } from '../turso/product-store';
import type { TursoProjectStore } from '../turso/project-store';
import type { CollectionPage, FetchResult, PageRequest, StoredJob } from '../types';
import type { ListingGallery } from '../types/listing-photos.types';
import type { RealEstateListing } from '../types/real-estate.types';
import type { Rejection } from '../types/rejection.types';
import { firstPageAgain } from './collection-completeness';
import { keyOfListing, type RejectionReason } from './listing-normalizer';
import type { GalleryPage, ListingPhotosService } from './listing-photos.service';
import { hasNextPage, isFirstPageAddress, isPageOfSearch } from './next-page';
import { logJobOutcome, type JobOutcome } from './outcome-log';
import type { PageRequester } from './page-requester';
import { ProductExtractorService } from './product-extractor.service';
import { normalizeProducts } from './product-normalizer';
import { keyOfProject } from './project-normalizer';
import { RealEstateExtractorService } from './real-estate-extractor.service';

const FIRST_PAGE = 1;
const NOT_FOUND = 404;
const CLIENT_ERROR_START = 400;
const CLIENT_ERROR_END = 499;
const NO_PROJECTS = 'no projects in the structured data of the page';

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
  galleries?: ListingGallery[];
  listings?: RealEstateListing[];
}

interface NoRecords extends Pick<JobOutcome, 'state' | 'reason' | 'rejections'> {
  kind: 'none';
  parserVersion: number | null;
  page?: PageListings;
  galleries?: ListingGallery[];
}

type Reading = CleanRecords | NoRecords;

type WriteMode = 'save' | 'correct';

type GallerySaver = Pick<ListingPhotosService, 'saveFetched' | 'saveReprocessed'>;

export type AdvertCardRecorder = (
  site: string,
  listings: RealEstateListing[],
  galleries: ListingGallery[],
  parserVersion: number,
  observedAt: Date
) => Promise<void>;

export class JobOutcomeService {
  private productExtractor = new ProductExtractorService();
  private realEstateExtractor = new RealEstateExtractorService();

  constructor(
    private readonly productStore: Pick<TursoProductStore, 'saveProducts' | 'correctProducts'>,
    private readonly homeStore: Pick<TursoHomeStore, 'saveListings' | 'correctListings'>,
    private readonly collectionStore: Pick<TursoCollectionStore, 'recordPage' | 'closeUnaccepted'>,
    private readonly pageRequester: Pick<PageRequester, 'request'>,
    private readonly listingPhotos: GallerySaver,
    private readonly projectStore: Pick<TursoProjectStore, 'saveProjects'>,
    private readonly projectPhotos: GallerySaver,
    private readonly recordAdvertCards?: AdvertCardRecorder
  ) {}

  async recordFetched(
    result: FetchResult,
    collection?: CollectionPage,
    nextPages?: PageRequest[]
  ): Promise<PageOutcome> {
    const reading = this.checkAskedPage(result.url, this.readRecords(result, 'save', collection), collection);
    const outcome = await this.storeRecords(result, reading);
    const hasNextPages = Boolean(nextPages && nextPages.length > 0);
    if (collection) {
      const shouldContinue = await this.recordPage(
        collection,
        this.readPage(result, reading, collection),
        new Date(result.fetchedAt),
        { hasNextPages, isRefused: isRefusal(result.statusCode, collection) }
      );
      if (shouldContinue && nextPages && hasNextPages) {
        await this.requestNextPage(collection, nextPages);
      }
    }
    const galleryPage = this.galleryPageOf(result, reading, collection);
    if (galleryPage) await this.gallerySaverOf(result.url).saveFetched(galleryPage);
    await this.noteAdvertCards(result, reading, collection);
    return outcome;
  }

  async recordReprocessed(result: FetchResult, collection?: CollectionPage): Promise<PageOutcome> {
    const reading = this.checkAskedPage(result.url, this.readRecords(result, 'correct', collection), collection);
    const outcome = await this.storeRecords(result, reading);
    const galleryPage = this.galleryPageOf(result, reading, collection);
    if (galleryPage) await this.gallerySaverOf(result.url).saveReprocessed(galleryPage);
    return outcome;
  }

  async recordFailure(
    { jobId, url, collection, nextPages }: StoredJob,
    reason: string,
    statusCode?: number
  ): Promise<void> {
    logJobOutcome({ jobId, url, state: 'failed', reason, statusCode: statusCode ?? null, saved: 0, rejections: [] });
    if (!collection) return;

    const isPastTheLastPage = statusCode === NOT_FOUND && collection.page > FIRST_PAGE;
    const hasNextPages = Boolean(nextPages && nextPages.length > 0);
    const shouldContinue = await this.recordPage(
      collection,
      pageWithoutListings(isPastTheLastPage ? null : reason),
      new Date(),
      { hasNextPages, isRefused: isRefusal(statusCode, collection) }
    );
    if (shouldContinue && nextPages && hasNextPages) {
      await this.requestNextPage(collection, nextPages);
    }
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

  private async recordPage(
    collection: CollectionPage,
    reading: PageReading,
    observedAt: Date,
    run: RunDecisionInput
  ): Promise<boolean> {
    if (!this.realEstateExtractor.isRealEstateSite(collection.search)) {
      return run.hasNextPages && !run.isRefused;
    }
    return this.collectionStore.recordPage(collection, reading, observedAt, run);
  }

  private async requestNextPage(collection: CollectionPage, nextPages: PageRequest[]): Promise<void> {
    const refusal = await this.pageRequester.request(nextPages);
    if (refusal === null) return;
    if (!this.realEstateExtractor.isRealEstateSite(collection.search)) return;
    await this.collectionStore.closeUnaccepted(
      collection,
      `page ${nextPages[0].collection.page} was not accepted: ${refusal}`
    );
  }

  private readPage({ html, url }: FetchResult, reading: Reading, collection: CollectionPage): PageReading {
    const { search, page, pages, pageParam } = collection;
    if (!reading.page || !this.isSameSite(url, search)) return pageWithoutListings('the page left the site of the search');
    if (!isPageOfSearch(url, search, pageParam)) return pageWithoutListings('the page left the search');

    const isUsable = reading.page.problem === null;
    return { ...reading.page, hasNextPage: isUsable && hasNextPage(html, url, page, pages > 1 ? pageParam : undefined) };
  }

  private async noteAdvertCards(result: FetchResult, reading: Reading, collection?: CollectionPage): Promise<void> {
    if (
      !this.recordAdvertCards ||
      reading.kind !== 'records' ||
      !reading.listings ||
      reading.parserVersion === null ||
      !collection ||
      !this.isInSearch(result.url, collection)
    ) {
      return;
    }
    const site = this.realEstateExtractor.realEstateSiteOf(result.url);
    if (!site) return;
    await this.recordAdvertCards(site, reading.listings, reading.galleries ?? [], reading.parserVersion, new Date(result.fetchedAt));
  }

  private gallerySaverOf(url: string): GallerySaver {
    return this.realEstateExtractor.isProjectSite(url) ? this.projectPhotos : this.listingPhotos;
  }

  private galleryPageOf(
    { jobId, url, fetchedAt }: FetchResult,
    { galleries }: Reading,
    collection?: CollectionPage
  ): GalleryPage | null {
    const site = this.realEstateExtractor.realEstateSiteOf(url);
    if (!site || !galleries || !collection || !this.isInSearch(url, collection)) return null;
    return { jobId, fetchedAt, site, collection, galleries };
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

    const reason = firstPageAgain(page);
    return { ...reading, state: 'needs_review', reason, page: { ...reading.page, problem: reason } };
  }

  private isInSearch(url: string, { search, pageParam }: CollectionPage): boolean {
    return this.isSameSite(url, search) && isPageOfSearch(url, search, pageParam);
  }

  private isSameSite(url: string, search: string): boolean {
    return this.realEstateExtractor.realEstateSiteOf(url) === this.realEstateExtractor.realEstateSiteOf(search);
  }

  private readRecords(result: FetchResult, mode: WriteMode, collection?: CollectionPage): Reading {
    try {
      if (this.realEstateExtractor.isProjectSite(result.url)) return this.readProjects(result, collection);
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
    const { listings, rejections, unread, galleries, metadata } = this.realEstateExtractor.extractListings(html, url);
    const errors = metadata.errors?.join('; ');
    const page: PageListings = {
      problem: errors ?? unidentifiedProblem(rejections),
      listings: [...listings.map(keyOfListing), ...unread],
      unread,
    };

    return listings.length === 0
      ? { ...needsReview(errors ?? 'no listings on the page', metadata.parserVersion, rejections), page, galleries }
      : {
          kind: 'records',
          state: 'completed',
          reason: errors ?? null,
          parserVersion: metadata.parserVersion,
          rejections,
          page,
          galleries,
          listings,
          save: (observedAt) =>
            mode === 'correct'
              ? this.homeStore.correctListings(listings, observedAt)
              : this.homeStore.saveListings(listings, observedAt),
        };
  }

  private readProjects({ html, url }: FetchResult, collection?: CollectionPage): Reading {
    const { projects, rejections, galleries, parserVersion } = this.realEstateExtractor.extractProjects(html, url);
    const listings = projects.map(keyOfProject);
    const problem = unidentifiedProblem(rejections);
    const search = collection && this.isInSearch(url, collection) ? collection.search : null;

    return projects.length === 0
      ? {
          ...needsReview(NO_PROJECTS, parserVersion, rejections),
          page: { problem: problem ?? NO_PROJECTS, listings, unread: [] },
        }
      : {
          kind: 'records',
          state: 'completed',
          reason: null,
          parserVersion,
          rejections,
          page: { problem, listings, unread: [] },
          galleries,
          save: (observedAt) => this.projectStore.saveProjects(projects, observedAt, search),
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

function unidentifiedProblem(rejections: Rejection[]): string | null {
  const unidentified = rejections.find(({ reason }) => UNIDENTIFIED_LISTING.has(reason));
  return unidentified ? `${unidentified.count} listings with ${unidentified.reason}` : null;
}

function isRefusal(statusCode: number | undefined, collection: CollectionPage): boolean {
  if (statusCode === undefined) return false;
  if (statusCode < CLIENT_ERROR_START || statusCode > CLIENT_ERROR_END) return false;
  return !(statusCode === NOT_FOUND && collection.page > FIRST_PAGE);
}

function pageWithoutListings(problem: string | null): PageReading {
  return { problem, listings: [], unread: [], hasNextPage: false };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
