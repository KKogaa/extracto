import axios, { AxiosInstance, isAxiosError } from 'axios';
import { CONFIG } from '../config';
import type { Action, CollectionPage, JobSubmissionResult, PageRequest } from '../types/schedule.types';

export class ApiClientService {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: CONFIG.fetchApi.baseUrl,
      timeout: 30000,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async submitScrapeJob(
    url: string,
    actions: Action[],
    options: Record<string, any> | undefined,
    collection: CollectionPage,
    nextPages?: PageRequest[]
  ): Promise<JobSubmissionResult> {
    const page =
      nextPages && nextPages.length > 0
        ? { url, actions, options, collection, nextPages }
        : { url, actions, options, collection };
    for (let attempt = 1; attempt < CONFIG.fetchApi.submitAttempts; attempt++) {
      const { retryable, ...result } = await this.submitOnce(page);
      if (!retryable) return result;
      await new Promise((resolve) => setTimeout(resolve, CONFIG.fetchApi.submitRetryDelayMs));
    }
    const { retryable, ...last } = await this.submitOnce(page);
    return retryable
      ? { success: false, error: `page lost after ${CONFIG.fetchApi.submitAttempts} submissions: ${last.error}` }
      : last;
  }

  private async submitOnce(page: object): Promise<JobSubmissionResult & { retryable?: boolean }> {
    try {
      const response = await this.client.post(CONFIG.fetchApi.scrapeEndpoint, page);
      return response.data.jobId ? { success: true, jobId: response.data.jobId } : { success: false, error: 'No jobId' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        retryable: isAxiosError(error) && (error.response?.status ?? 500) >= 500,
      };
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.client.get('/health');
      return response.status === 200;
    } catch { return false; }
  }
}
