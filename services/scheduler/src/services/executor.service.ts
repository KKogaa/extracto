import type {
  ScrapeSchedule,
  ScrapeConfig,
  Action,
  CollectionPage,
  JobSubmissionResult,
} from '../types/schedule.types';
import { ApiClientService } from './api-client.service';

const DEFAULT_PAGE_PARAM = 'page';
const PAGE_SLOT = '{{page}}';
const FIRST_PAGE = 1;

export class ExecutorService {
  private apiClient: ApiClientService;

  constructor() {
    this.apiClient = new ApiClientService();
  }

  async executeSchedule(schedule: ScrapeSchedule): Promise<void> {
    console.log(`\n🚀 Executing: ${schedule.name}`);
    const startTime = Date.now();
    const startedAt = new Date(startTime).toISOString();
    let pagesSubmitted = 0;
    let pagesFailed = 0;
    
    try {
      const { scrapeConfig } = schedule;
      
      if (scrapeConfig.pagination?.enabled) {
        const result = await this.executePaginatedScrape(scrapeConfig, startedAt);
        pagesSubmitted = result.submitted;
        pagesFailed = result.failed;
      } else {
        const result = await this.executeSingleScrape(scrapeConfig, startedAt);
        pagesSubmitted = result ? 1 : 0;
        pagesFailed = result ? 0 : 1;
      }
      
      const duration = Date.now() - startTime;
      console.log(`✅ Completed in ${(duration / 1000).toFixed(2)}s`);
      console.log(`   Pages submitted: ${pagesSubmitted}`);
      console.log(`   Pages failed: ${pagesFailed}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`❌ Failed: ${msg}`);
    }
  }

  private async executePaginatedScrape(
    config: ScrapeConfig,
    startedAt: string
  ): Promise<{ submitted: number; failed: number }> {
    const { baseUrl, pagination, rateLimit } = config;
    const { startPage, endPage, pageParam = DEFAULT_PAGE_PARAM } = pagination!;
    const batchSize = rateLimit.batchSize || 1;
    const pages = Array.from({ length: endPage - startPage + 1 }, (_, i) => startPage + i);
    
    let submitted = 0;
    let failed = 0;
    
    for (let i = 0; i < pages.length; i += batchSize) {
      const batch = pages.slice(i, i + batchSize);
      console.log(`   Batch ${Math.floor(i / batchSize) + 1}: pages ${batch[0]}-${batch[batch.length - 1]}`);
      
      const results = await Promise.all(
        batch.map(p => this.submitPage(config, { search: baseUrl, startedAt, page: p, pages: pages.length, pageParam }))
      );
      
      for (const r of results) {
        if (r.success && r.jobId) {
          submitted++;
          console.log(`     ✅ Page ${r.page}: ${r.jobId}`);
        } else {
          failed++;
          console.error(`     ❌ Page ${r.page}: ${r.error}`);
        }
      }
      
      if (i + batchSize < pages.length) {
        await this.sleep(rateLimit.delayBetweenBatches || rateLimit.delayBetweenPages);
      }
    }
    
    return { submitted, failed };
  }

  private async executeSingleScrape({ baseUrl, actions, options }: ScrapeConfig, startedAt: string): Promise<boolean> {
    const collection = { search: baseUrl, startedAt, page: 1, pages: 1 };
    const result = await this.apiClient.submitScrapeJob(baseUrl, actions, options, collection);
    
    if (result.success && result.jobId) {
      console.log(`   ✅ Job submitted: ${result.jobId}`);
      return true;
    } else {
      console.error(`   ❌ Job failed: ${result.error}`);
      return false;
    }
  }

  private async submitPage(
    { actions, options }: ScrapeConfig,
    collection: CollectionPage
  ): Promise<JobSubmissionResult> {
    const { page } = collection;
    const url = pageUrl(collection);
    const processedActions = actions.map(a => {
      const processed = { ...a };
      if (processed.url) processed.url = processed.url.replace(/{{url}}/g, url);
      return processed;
    });
    const result = await this.apiClient.submitScrapeJob(url, processedActions, options, collection);
    return { ...result, page };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
  }
}

function pageUrl({ search, page, pageParam = DEFAULT_PAGE_PARAM }: CollectionPage): string {
  if (!pageParam.includes(PAGE_SLOT)) return `${search}?${pageParam}=${page}`;
  return page <= FIRST_PAGE ? search : new URL(pageParam.replace(PAGE_SLOT, String(page)), search).href;
}
