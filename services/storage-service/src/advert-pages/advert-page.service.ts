import { load } from 'cheerio';
import { arePhotosAllowed, readPermissionRecords } from '../permissions/permitted-dates';
import type { PageOutcome } from '../raw-pages/raw-page-store';
import { logAdvertOutcome, type AdvertOutcomes } from '../services/advert-outcomes';
import type { PhotoSettings } from '../services/listing-photos.service';
import { normalizePhotos } from '../services/photo-normalizer';
import type { TursoAdvertPageStore } from '../turso/advert-page-store';
import type { TursoPhotoStore } from '../turso/photo-store';
import type { AdvertPage, FetchResult, StoredJob } from '../types';
import { hasBlockSign, isGoneStatus, isLoginPath, isStopStatus } from './block-signs';
import { advertPrefixUrl, type AdvertPlan } from './plan';

export interface AdvertPageRules {
  retryAfterMs: number;
  maxTries: number;
  maxNotAdvertStreak: number;
}

export class AdvertPageService implements AdvertOutcomes {
  private readonly notAdvertStreak = new Map<string, number>();

  constructor(
    private readonly plans: readonly AdvertPlan[],
    private readonly advertPages: Pick<TursoAdvertPageStore, 'site' | 'ensureSite' | 'stopSite' | 'recordAnswer'>,
    private readonly photoStore: Pick<TursoPhotoStore, 'saveAdvert'>,
    private readonly photoSettings: PhotoSettings,
    private readonly permissionRecordsPath: string,
    private readonly rules: AdvertPageRules,
    private readonly now: () => Date = () => new Date()
  ) {}

  recordFetched(result: FetchResult, advert: AdvertPage): Promise<PageOutcome> {
    return this.handlePage(result, advert, false);
  }

  recordReprocessed(result: FetchResult, advert: AdvertPage): Promise<PageOutcome> {
    return this.handlePage(result, advert, true);
  }

  async recordFailure(job: StoredJob & { advert: AdvertPage }, reason: string, statusCode?: number): Promise<void> {
    const plan = this.planFor(job.url);
    if (!plan) {
      logAdvertOutcome(job.jobId, job.url, job.advert.id, 'no_plan', null, statusCode ?? null);
      return;
    }

    const current = this.now();
    const today = dayOf(current);
    const answeredAt = current.toISOString();

    if (isStopStatus(statusCode)) {
      await this.stopFor(plan.domain, `http_${statusCode}`, today, answeredAt, job, statusCode ?? null);
      return;
    }
    if (reasonMentionsLogin(reason, plan.loginPaths)) {
      await this.stopFor(plan.domain, 'login_redirect', today, answeredAt, job, statusCode ?? null);
      return;
    }
    if (isGoneStatus(statusCode)) {
      await this.advertPages.recordAnswer(plan.domain, job.advert.id, {
        answeredAt,
        problem: 'gone',
        photos: null,
        retryAt: null,
        maxTries: this.rules.maxTries,
      });
      logAdvertOutcome(job.jobId, job.url, job.advert.id, 'gone', null, statusCode ?? null);
      return;
    }

    await this.advertPages.recordAnswer(plan.domain, job.advert.id, {
      answeredAt,
      problem: 'failed',
      photos: null,
      retryAt: this.retryAt(current),
      maxTries: this.rules.maxTries,
    });
    logAdvertOutcome(job.jobId, job.url, job.advert.id, 'failed', null, statusCode ?? null);
  }

  private async handlePage(result: FetchResult, advert: AdvertPage, isReprocess: boolean): Promise<PageOutcome> {
    const plan = this.planFor(result.url);
    if (!plan) {
      logAdvertOutcome(result.jobId, result.url, advert.id, 'no_plan', null, result.statusCode ?? null);
      return { state: 'completed', reason: 'no_plan', parserVersion: null };
    }

    const current = this.now();
    const today = dayOf(current);
    const answeredAt = current.toISOString();
    const readAtDate = new Date(result.fetchedAt);
    const readAt = readAtDate.toISOString();
    const statusCode = result.statusCode ?? null;
    const job: StoredJob & { advert: AdvertPage } = { jobId: result.jobId, url: result.url, advert };

    if (!isReprocess && isStopStatus(result.statusCode)) {
      await this.stopFor(plan.domain, `http_${result.statusCode}`, today, answeredAt, job, statusCode);
      return { state: 'failed', reason: 'stopped', parserVersion: plan.reader.version };
    }
    if (!isReprocess && isLoginPath(result.url, plan.loginPaths)) {
      await this.stopFor(plan.domain, 'login_redirect', today, answeredAt, job, statusCode);
      return { state: 'failed', reason: 'stopped', parserVersion: plan.reader.version };
    }
    if (isGoneStatus(result.statusCode) || redirectedOffAdvertPath(result.url, plan)) {
      await this.advertPages.recordAnswer(plan.domain, advert.id, {
        answeredAt,
        problem: 'gone',
        photos: null,
        retryAt: null,
        maxTries: this.rules.maxTries,
      });
      logAdvertOutcome(result.jobId, result.url, advert.id, 'gone', null, statusCode);
      return { state: 'completed', reason: 'gone', parserVersion: plan.reader.version };
    }

    const $ = load(result.html);
    const facts = plan.reader.read($, result.url);
    if (!facts) {
      return this.handleUnrecognised($, plan, job, isReprocess, current, statusCode);
    }

    this.notAdvertStreak.set(plan.domain, 0);

    if (facts.advertId !== null && facts.advertId !== advert.id) {
      await this.advertPages.recordAnswer(plan.domain, advert.id, {
        answeredAt,
        problem: 'not_an_advert',
        photos: null,
        retryAt: this.retryAt(current),
        maxTries: this.rules.maxTries,
      });
      logAdvertOutcome(result.jobId, result.url, advert.id, 'wrong_advert', null, statusCode);
      return { state: 'needs_review', reason: 'wrong_advert', parserVersion: plan.reader.version };
    }

    const site = (await this.advertPages.site(plan.domain)) ?? (await this.advertPages.ensureSite(plan.domain, today));
    if (site.state === 'proving') {
      await this.advertPages.recordAnswer(plan.domain, advert.id, {
        answeredAt,
        readAt,
        problem: null,
        photos: 0,
        retryAt: null,
        maxTries: this.rules.maxTries,
      });
      logAdvertOutcome(result.jobId, result.url, advert.id, 'proved', 0, statusCode);
      return { state: 'completed', reason: null, parserVersion: plan.reader.version };
    }

    if (site.state !== 'running') {
      if (!isReprocess) {
        await this.advertPages.recordAnswer(plan.domain, advert.id, {
          answeredAt,
          problem: 'failed',
          photos: null,
          retryAt: null,
          maxTries: this.rules.maxTries,
        });
      }
      logAdvertOutcome(result.jobId, result.url, advert.id, 'stopped', null, statusCode);
      return { state: 'completed', reason: 'site_stopped', parserVersion: plan.reader.version };
    }

    const normalized = normalizePhotos(
      [{ listing: [plan.domain, advert.id, 'rent'], images: facts.photos }],
      { ...this.photoSettings, hosts: this.photoSettings.hosts[plan.domain] ?? [] }
    );
    const photos = normalized.listings[0]?.photos ?? [];
    if (photos.length === 0) {
      await this.advertPages.recordAnswer(plan.domain, advert.id, {
        answeredAt,
        problem: 'no_photos',
        photos: null,
        retryAt: this.retryAt(current),
        maxTries: this.rules.maxTries,
      });
      logAdvertOutcome(result.jobId, result.url, advert.id, 'no_photos', 0, statusCode);
      return { state: 'completed', reason: 'no_photos', parserVersion: plan.reader.version };
    }

    const saved = await this.photoStore.saveAdvert(plan.domain, advert.id, photos, readAtDate, () =>
      this.isAllowed(plan, readAtDate)
    );
    if (!saved) {
      if (!isReprocess) {
        await this.advertPages.recordAnswer(plan.domain, advert.id, {
          answeredAt,
          problem: 'failed',
          photos: null,
          retryAt: null,
          maxTries: this.rules.maxTries,
        });
      }
      logAdvertOutcome(result.jobId, result.url, advert.id, 'not_allowed', null, statusCode);
      return { state: 'completed', reason: 'not_allowed', parserVersion: plan.reader.version };
    }

    await this.advertPages.recordAnswer(plan.domain, advert.id, {
      answeredAt,
      readAt,
      problem: null,
      photos: photos.length,
      retryAt: null,
      maxTries: this.rules.maxTries,
    });
    logAdvertOutcome(result.jobId, result.url, advert.id, 'saved', photos.length, statusCode);
    return { state: 'completed', reason: null, parserVersion: plan.reader.version };
  }

  private async handleUnrecognised(
    $: ReturnType<typeof load>,
    plan: AdvertPlan,
    job: StoredJob & { advert: AdvertPage },
    isReprocess: boolean,
    current: Date,
    statusCode: number | null
  ): Promise<PageOutcome> {
    const answeredAt = current.toISOString();
    const today = dayOf(current);

    if (!isReprocess && hasBlockSign($)) {
      await this.stopFor(plan.domain, 'block_sign', today, answeredAt, job, statusCode);
      return { state: 'failed', reason: 'stopped', parserVersion: plan.reader.version };
    }

    await this.advertPages.recordAnswer(plan.domain, job.advert.id, {
      answeredAt,
      problem: 'not_an_advert',
      photos: null,
      retryAt: this.retryAt(current),
      maxTries: this.rules.maxTries,
    });

    if (!isReprocess) {
      const streak = (this.notAdvertStreak.get(plan.domain) ?? 0) + 1;
      this.notAdvertStreak.set(plan.domain, streak);
      if (streak >= this.rules.maxNotAdvertStreak) {
        await this.advertPages.stopSite(plan.domain, 'not_an_advert_streak', today);
        this.notAdvertStreak.set(plan.domain, 0);
        logAdvertOutcome(job.jobId, job.url, job.advert.id, 'stopped', null, statusCode);
        return { state: 'needs_review', reason: 'not_an_advert_streak', parserVersion: plan.reader.version };
      }
    }

    logAdvertOutcome(job.jobId, job.url, job.advert.id, 'not_an_advert', null, statusCode);
    return { state: 'needs_review', reason: 'not_an_advert', parserVersion: plan.reader.version };
  }

  private async stopFor(
    domain: string,
    reason: string,
    today: string,
    answeredAt: string,
    job: StoredJob & { advert: AdvertPage },
    statusCode: number | null
  ): Promise<void> {
    await this.advertPages.stopSite(domain, reason, today);
    await this.advertPages.recordAnswer(domain, job.advert.id, {
      answeredAt,
      problem: 'failed',
      photos: null,
      retryAt: null,
      maxTries: this.rules.maxTries,
    });
    logAdvertOutcome(job.jobId, job.url, job.advert.id, 'stopped', null, statusCode);
  }

  private isAllowed(plan: AdvertPlan, readAt: Date): boolean {
    const { records, problem } = readPermissionRecords(this.permissionRecordsPath);
    if (problem !== undefined) return false;
    const url = advertPrefixUrl(plan);
    return [readAt, this.now()].every((moment) => arePhotosAllowed(records, url, dayOf(moment)));
  }

  private planFor(url: string): AdvertPlan | undefined {
    if (!URL.canParse(url)) return undefined;
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    return this.plans.find((plan) => plan.domain === host);
  }

  private retryAt(current: Date): string {
    return new Date(current.getTime() + this.rules.retryAfterMs).toISOString();
  }
}

function redirectedOffAdvertPath(url: string, plan: AdvertPlan): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  if (host !== plan.domain) return false;
  const prefix = plan.pathPrefix.replace(/\/?$/, '/');
  return parsed.pathname !== plan.pathPrefix && !parsed.pathname.startsWith(prefix);
}

function reasonMentionsLogin(reason: string, loginPaths: RegExp): boolean {
  const refusedPath = reason.match(/does not cover (\S+)/)?.[1];
  if (refusedPath && loginPaths.test(refusedPath)) return true;
  return /redirect/i.test(reason) && loginPaths.test(reason);
}

function dayOf(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}
