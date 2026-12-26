import type { PageOutcome, RawPageStore, WaitingPage } from '../raw-pages/raw-page-store';
import { checkSize } from '../raw-pages/size-check';
import type { JobOutcomeService } from './job-outcome.service';
import { PassLoop } from './pass-loop';

export class PageProcessor extends PassLoop {
  constructor(
    private readonly pages: Pick<RawPageStore, 'waitingJobIds' | 'waitingPage' | 'recordOutcome' | 'deleteOverLimit' | 'isFull'>,
    private readonly outcomes: Pick<JobOutcomeService, 'recordFetched' | 'recordFailure'>,
    private readonly checkTurso: () => Promise<unknown>
  ) {
    super('The waiting pages are tried again within a minute');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    for (const jobId of await this.pages.waitingJobIds()) {
      if (this.stopped) return;
      const page = await this.pages.waitingPage(jobId);
      if (page && !(await this.process(page))) await this.checkTurso();
    }
    if (this.pages.isFull) await checkSize(this.pages);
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
