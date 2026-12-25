import type { ScrapeSchedule, ScrapeConfig, CollectionPage } from '../types/schedule.types';
import { ApiClientService } from './api-client.service';

const DEFAULT_PAGE_PARAM = 'page';
const PAGE_SLOT = '{{page}}';
const SEARCH_SLOT = '{{search}}';
const FIRST_PAGE = 1;

interface Submission {
  url: string;
  collection: CollectionPage;
}

export class ExecutorService {
  private apiClient: ApiClientService;

  constructor() {
    this.apiClient = new ApiClientService();
  }

  async executeSchedule(schedule: ScrapeSchedule): Promise<void> {
    console.log(`\n🚀 Executing: ${schedule.name}`);
    const startTime = Date.now();
    const startedAt = new Date(startTime).toISOString();
    
    try {
      const { submitted, failed } = await this.submitAll(schedule.scrapeConfig, startedAt);
      
      const duration = Date.now() - startTime;
      console.log(`✅ Completed in ${(duration / 1000).toFixed(2)}s`);
      console.log(`   Pages submitted: ${submitted}`);
      console.log(`   Pages failed: ${failed}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`❌ Failed: ${msg}`);
    }
  }

  private async submitAll(config: ScrapeConfig, startedAt: string): Promise<{ submitted: number; failed: number }> {
    const { rateLimit } = config;
    const batchSize = rateLimit.batchSize || 1;
    const submissions = submissionsOf(config, startedAt);
    let submitted = 0;
    
    for (let i = 0; i < submissions.length; i += batchSize) {
      const batch = submissions.slice(i, i + batchSize);
      console.log(`   Batch ${i / batchSize + 1} of ${Math.ceil(submissions.length / batchSize)}`);
      
      const accepted = await Promise.all(batch.map(submission => this.submitPage(config, submission)));
      submitted += accepted.filter(Boolean).length;
      
      if (i + batchSize < submissions.length) {
        await this.sleep(rateLimit.delayBetweenBatches || rateLimit.delayBetweenPages);
      }
    }
    
    return { submitted, failed: submissions.length - submitted };
  }

  private async submitPage({ actions, options }: ScrapeConfig, { url, collection }: Submission): Promise<boolean> {
    const processedActions = actions.map(a => (a.url ? { ...a, url: a.url.replace(/{{url}}/g, url) } : a));
    const { success, jobId, error } = await this.apiClient.submitScrapeJob(url, processedActions, options, collection);
    
    if (success && jobId) {
      console.log(`     ✅ ${url}: ${jobId}`);
      return true;
    }
    console.error(`     ❌ ${url}: ${error}`);
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
  }
}

function submissionsOf(config: ScrapeConfig, startedAt: string): Submission[] {
  const { searches = [''] } = config;
  return searches.flatMap(name => pagesOfSearch(config, name, startedAt));
}

function pagesOfSearch({ baseUrl, pagination }: ScrapeConfig, name: string, startedAt: string): Submission[] {
  const search = baseUrl.replace(SEARCH_SLOT, name);
  if (!pagination?.enabled) {
    return [{ url: search, collection: { search, startedAt, page: FIRST_PAGE, pages: 1 } }];
  }

  const { startPage, endPage } = pagination;
  const pageParam = (pagination.pageParam ?? DEFAULT_PAGE_PARAM).replace(SEARCH_SLOT, name);
  const pages = endPage - startPage + 1;
  return Array.from({ length: pages }, (_, i) => {
    const page = startPage + i;
    const isBareSearch = i === 0 && startPage <= FIRST_PAGE;
    return {
      url: isBareSearch ? search : pageUrl(search, pageParam, page),
      collection: { search, startedAt, page, pages, pageParam },
    };
  });
}

function pageUrl(search: string, pageParam: string, page: number): string {
  if (!pageParam.includes(PAGE_SLOT)) return `${search}?${pageParam}=${page}`;
  return new URL(pageParam.replace(PAGE_SLOT, String(page)), search).href;
}
