import { CONFIG } from '../config';
import type { PageOutcome, RawPageStore, WaitingPage } from '../raw-pages/raw-page-store';
import { checkSize } from '../raw-pages/size-check';
import type { JobOutcomeService } from './job-outcome.service';
import { PassLoop } from './pass-loop';

export class PageProcessor extends PassLoop {
  constructor(
    private readonly pages: Pick<RawPageStore, 'nextWaiting' | 'recordOutcome' | 'deleteOverLimit' | 'isFull'>,
    private readonly outcomes: Pick<JobOutcomeService, 'recordFetched' | 'recordFailure'>
  ) {
    super('Failed to read the waiting pages');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    const failed: string[] = [];
    for (let page = await this.nextAfter(failed); page; page = await this.nextAfter(failed)) {
      if (!(await this.process(page))) failed.push(page.job.jobId);
    }
    if (this.pages.isFull) await checkSize(this.pages);
  }

  private async nextAfter(failed: string[]): Promise<WaitingPage | null> {
    if (this.stopped || failed.length === CONFIG.passes.maxFailures) return null;
    return this.pages.nextWaiting(failed);
  }

  private async process(page: WaitingPage): Promise<boolean> {
    const { jobId } = page.job;
    try {
      await this.pages.recordOutcome(jobId, await this.storeRecords(page));
      return true;
    } catch (error) {
      console.error(`The page of job ${jobId} stays waiting and is tried again within a minute:`, error);
      return false;
    }
  }

  private async storeRecords(page: WaitingPage): Promise<PageOutcome> {
    if (page.kind === 'readable') return this.outcomes.recordFetched(page.result, page.job.collection);

    await this.outcomes.recordFailure(page.job, page.reason, page.statusCode);
    return { state: 'failed', reason: page.reason, parserVersion: null };
  }
}
