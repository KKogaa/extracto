import type { PageOutcome, PendingState, RawPageStore, WaitingPage } from '../raw-pages/raw-page-store';
import { checkSize } from '../raw-pages/size-check';
import type { AdvertPage } from '../types';
import { logOnlyAdvertOutcomes, type AdvertOutcomes } from './advert-outcomes';
import type { JobOutcomeService } from './job-outcome.service';
import { PassLoop } from './pass-loop';

export class PageProcessor extends PassLoop {
  constructor(
    private readonly pages: Pick<RawPageStore, 'waitingJobIds' | 'waitingPage' | 'recordOutcome' | 'deleteOverLimit' | 'isFull'>,
    private readonly outcomes: Pick<JobOutcomeService, 'recordFetched' | 'recordReprocessed' | 'recordFailure'>,
    private readonly checkTurso: () => Promise<unknown>,
    private readonly advertOutcomes: AdvertOutcomes = logOnlyAdvertOutcomes
  ) {
    super('The waiting pages are tried again within a minute');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    await this.processState('waiting');
    await this.processState('reprocess');
    if (this.pages.isFull) await checkSize(this.pages);
  }

  private async processState(state: PendingState): Promise<void> {
    for (const jobId of await this.pages.waitingJobIds(state)) {
      if (this.stopped) return;
      const page = await this.pages.waitingPage(jobId, state);
      if (page && !(await this.process(page, state))) await this.checkTurso();
    }
  }

  private async process(page: WaitingPage, state: PendingState): Promise<boolean> {
    const { jobId } = page.job;
    try {
      await this.pages.recordOutcome(jobId, await this.storeRecords(page, state));
      return true;
    } catch (error) {
      console.error(`The page of job ${jobId} stays ${state} and is tried again within a minute:`, error);
      return false;
    }
  }

  private async storeRecords(page: WaitingPage, state: PendingState): Promise<PageOutcome> {
    if (page.job.advert) {
      return this.storeAdvert(page, state, page.job.advert);
    }

    if (state === 'reprocess') {
      if (page.kind === 'readable') return this.outcomes.recordReprocessed(page.result, page.job.collection);

      await this.outcomes.recordFailure({ jobId: page.job.jobId, url: page.job.url }, page.reason, page.statusCode);
      return { state: 'failed', reason: page.reason, parserVersion: null };
    }

    if (page.kind === 'readable') {
      return this.outcomes.recordFetched(page.result, page.job.collection, page.job.nextPages);
    }

    await this.outcomes.recordFailure(page.job, page.reason, page.statusCode);
    return { state: 'failed', reason: page.reason, parserVersion: null };
  }

  private async storeAdvert(page: WaitingPage, state: PendingState, advert: AdvertPage): Promise<PageOutcome> {
    if (page.kind === 'readable') {
      return state === 'reprocess'
        ? this.advertOutcomes.recordReprocessed(page.result, advert)
        : this.advertOutcomes.recordFetched(page.result, advert);
    }

    await this.advertOutcomes.recordFailure({ ...page.job, advert }, page.reason, page.statusCode);
    return { state: 'failed', reason: page.reason, parserVersion: null };
  }
}
