import type { ScrapeSchedule, ScrapeConfig, PageRequest } from '../types/schedule.types';
import { ApiClientService } from './api-client.service';

const DEFAULT_PAGE_PARAM = 'page';
const PAGE_SLOT = '{{page}}';
const SEARCH_SLOT = '{{search}}';
const FIRST_PAGE = 1;

interface SearchSubmission {
  first: PageRequest;
  nextPages: PageRequest[];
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
      console.log(`   Searches submitted: ${submitted}`);
      console.log(`   Searches failed: ${failed}`);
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
      
      const accepted = await Promise.all(batch.map(submission => this.submitSearch(submission)));
      submitted += accepted.filter(Boolean).length;
      
      if (i + batchSize < submissions.length) {
        await this.sleep(rateLimit.delayBetweenBatches || rateLimit.delayBetweenPages);
      }
    }
    
    return { submitted, failed: submissions.length - submitted };
  }

  private async submitSearch({ first, nextPages }: SearchSubmission): Promise<boolean> {
    const { success, jobId, error } = await this.apiClient.submitScrapeJob(
      first.url,
      first.actions ?? [],
      first.options,
      first.collection,
      nextPages.length > 0 ? nextPages : undefined
    );
    
    if (success && jobId) {
      console.log(`     ✅ ${first.url}: ${jobId}`);
      return true;
    }
    console.error(`     ❌ ${first.url}: ${error}`);
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
  }
}

function submissionsOf(config: ScrapeConfig, startedAt: string): SearchSubmission[] {
  const { searches = [''] } = config;
  return searches.map(name => {
    const [first, ...nextPages] = pagesOfSearch(config, name, startedAt);
    return { first, nextPages };
  });
}

function pagesOfSearch({ baseUrl, pagination, actions, options }: ScrapeConfig, name: string, startedAt: string): PageRequest[] {
  const search = baseUrl.replace(SEARCH_SLOT, name);
  const toRequest = (url: string, collection: PageRequest['collection']): PageRequest => ({
    url,
    actions: actions.map(a => (a.url ? { ...a, url: a.url.replace(/{{url}}/g, url) } : a)),
    ...(options !== undefined ? { options } : {}),
    collection,
  });
  if (!pagination?.enabled) {
    return [toRequest(search, { search, startedAt, page: FIRST_PAGE, pages: 1 })];
  }

  const { startPage, endPage } = pagination;
  const pageParam = (pagination.pageParam ?? DEFAULT_PAGE_PARAM).replace(SEARCH_SLOT, name);
  const pages = endPage - startPage + 1;
  return Array.from({ length: pages }, (_, i) => {
    const page = startPage + i;
    const isBareSearch = i === 0 && startPage <= FIRST_PAGE;
    return toRequest(isBareSearch ? search : pageUrl(search, pageParam, page), {
      search,
      startedAt,
      page,
      pages,
      pageParam,
    });
  });
}

function pageUrl(search: string, pageParam: string, page: number): string {
  if (!pageParam.includes(PAGE_SLOT)) return `${search}?${pageParam}=${page}`;
  return new URL(pageParam.replace(PAGE_SLOT, String(page)), search).href;
}
