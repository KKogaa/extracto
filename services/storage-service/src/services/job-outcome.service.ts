import type { StorageService } from './storage.service';
import { ProductExtractorService } from './product-extractor.service';
import type { ProductStorageService } from './product-storage.service';
import { RealEstateExtractorService } from './real-estate-extractor.service';
import type { RealEstateStorageService } from './real-estate-storage.service';
import type { FetchResult, JobState } from '../types';

interface Outcome {
  state: JobState;
  reason?: string;
}

interface UpsertStats {
  inserted: number;
  updated: number;
  errors: number;
}

const COMPLETED: Outcome = { state: 'completed' };

/**
 * JobOutcomeService
 * Decides how each collection ended and records it with its listings.
 */
export class JobOutcomeService {
  private productExtractor = new ProductExtractorService();
  private realEstateExtractor = new RealEstateExtractorService();

  constructor(
    private readonly storageService: Pick<StorageService, 'saveResult'>,
    private readonly productStorage: Pick<ProductStorageService, 'upsertProducts'>,
    private readonly realEstateStorage: Pick<RealEstateStorageService, 'upsertListings'>
  ) {}

  async recordFetched(result: FetchResult): Promise<void> {
    // Saved before extraction so that an interrupted run still leaves a record.
    await this.storageService.saveResult(result, 'unknown');
    const outcome = await this.storeListings(result).catch((error): Outcome => {
      console.error(`❌ Failed to extract/save listings for job ${result.jobId}:`, error);
      const message = error instanceof Error ? error.message : String(error);
      return { state: 'failed', reason: `Step extraction failed: ${message}` };
    });
    await this.storageService.saveResult(result, outcome.state, outcome.reason);
  }

  /** A failed collection has no page to extract from. */
  async recordFailure(jobId: string, url: string, reason: string, statusCode?: number): Promise<void> {
    const result: FetchResult = { jobId, url, html: '', fetchedAt: new Date(), ...(statusCode && { statusCode }) };
    await this.storageService.saveResult(result, 'failed', reason);
  }

  private async storeListings(result: FetchResult): Promise<Outcome> {
    // Determine if this is a real estate site or product site
    // Check both URL and extract domain from URL for matching
    const isRealEstate =
      this.realEstateExtractor.isRealEstateSite(result.url) || this.isRealEstateDomain(result.url);

    return isRealEstate ? this.extractAndSaveRealEstate(result) : this.extractAndSaveProducts(result);
  }

  /**
   * Check if URL domain is a real estate site by extracting domain
   */
  private isRealEstateDomain(url: string): boolean {
    try {
      const urlObj = new URL(url);
      const hostname = urlObj.hostname.replace(/^www\./, '');
      
      const realEstateDomains = [
        'urbania.pe',
        'urbania',  // Handle cases where only domain name is saved
        'adondevivir.com',
        'adondevivir',
        'properati.com.pe',
        'properati',
        'nexoinmobiliario.pe',
        'nexoinmobiliario',
      ];
      
      return realEstateDomains.some(domain => hostname.includes(domain));
    } catch (error) {
      return false;
    }
  }

  /**
   * Extract products from completed job and save to products collection.
   * A job with no saved data is only expected to list products on a supported store.
   */
  private async extractAndSaveProducts(result: FetchResult): Promise<Outcome> {
    if (!result.extractedData || Object.keys(result.extractedData).length === 0) {
      console.log(`⚠️  Job ${result.jobId} has no extractedData, skipping product extraction`);
      console.log(`💡 Tip: Use actions with "saveTo" parameter to populate extractedData`);
      return result.url.includes('falabella.com') ? this.needsReview(result, 'the job saved no data') : COMPLETED;
    }

    const extraction = this.productExtractor.extractProducts(
      this.prepareDataForExtraction(result.extractedData),
      result.url,
      result.jobId
    );

    if (extraction.products.length === 0) {
      return this.needsReview(result, extraction.metadata.errors?.join('; ') ?? 'no products in the saved data');
    }

    console.log(
      `✅ Extracted ${extraction.products.length} products using ${extraction.metadata.strategyUsed} strategy`
    );

    const stats = await this.productStorage.upsertProducts(extraction.products);
    return this.stored(result, 'products', stats);
  }

  /**
   * Extract real estate listings from completed job and save to real_estate_listings collection
   */
  private async extractAndSaveRealEstate(result: FetchResult): Promise<Outcome> {
    // For real estate, we primarily work with HTML
    const extraction = this.realEstateExtractor.extractListings(
      result.html || result.extractedData,
      result.url,
      result.jobId
    );

    if (extraction.listings.length === 0) {
      return this.needsReview(result, extraction.metadata.errors?.join('; ') ?? 'no listings on the page');
    }

    console.log(
      `✅ Extracted ${extraction.listings.length} real estate listings using ${extraction.metadata.strategyUsed} strategy`
    );

    const stats = await this.realEstateStorage.upsertListings(extraction.listings);
    return this.stored(result, 'listings', stats);
  }

  private needsReview(result: FetchResult, cause: string): Outcome {
    console.log(`⚠️  Job ${result.jobId} needs review, no listings extracted: ${cause}`);
    return { state: 'needs_review', reason: `No listings extracted: ${cause}` };
  }

  private stored(result: FetchResult, kind: string, stats: UpsertStats): Outcome {
    console.log(
      `✅ Upsert of ${kind} complete for job ${result.jobId}: ${stats.inserted} new, ${stats.updated} updated, ${stats.errors} errors`
    );
    return stats.errors === 0
      ? COMPLETED
      : { state: 'failed', reason: `Step storage failed: ${stats.errors} ${kind} were not saved` };
  }

  /**
   * Prepare extractedData for product extraction
   * Handles cases where data is stored as JSON strings
   */
  private prepareDataForExtraction(extractedData: Record<string, any>): any {
    // Check common keys where product data might be stored
    const possibleKeys = ['productData', 'nextData', 'data', 'products'];
    
    for (const key of possibleKeys) {
      if (extractedData[key]) {
        const value = extractedData[key];
        
        // If it's a string, try to parse it as JSON
        if (typeof value === 'string') {
          try {
            console.log(`[DEBUG] Parsing ${key} as JSON (length: ${value.length})`);
            const parsed = JSON.parse(value);
            console.log(`[DEBUG] Successfully parsed ${key}`);
            return parsed;
          } catch (e) {
            console.log(`[DEBUG] Failed to parse ${key} as JSON:`, e instanceof Error ? e.message : e);
            continue;
          }
        } else if (typeof value === 'object' && value !== null) {
          // Already an object, use it directly
          console.log(`[DEBUG] Using ${key} as object`);
          return value;
        }
      }
    }
    
    // If no known keys found, return the extractedData as-is
    console.log(`[DEBUG] No known data keys found, using extractedData as-is`);
    return extractedData;
  }
}
