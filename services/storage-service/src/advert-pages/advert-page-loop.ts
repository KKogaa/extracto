import { arePhotosAllowed, readPermissionRecords } from '../permissions/permitted-dates';
import type { RawPageStore } from '../raw-pages/raw-page-store';
import { logAdvertOutcome } from '../services/advert-outcomes';
import type { PageRequester } from '../services/page-requester';
import { PassLoop } from '../services/pass-loop';
import type { TursoAdvertPageStore } from '../turso/advert-page-store';
import { advertPrefixUrl, type AdvertPlan } from './plan';

export interface AdvertLoopSettings {
  unansweredAfterMs: number;
  retryAfterMs: number;
  maxTries: number;
}

export class AdvertPageLoop extends PassLoop {
  constructor(
    private readonly plans: readonly AdvertPlan[],
    private readonly advertPages: Pick<
      TursoAdvertPageStore,
      'ensureSite' | 'site' | 'hasUnanswered' | 'markUnanswered' | 'nextDue' | 'recordRequest' | 'recordAnswer'
    >,
    private readonly rawPages: Pick<RawPageStore, 'isFull'>,
    private readonly pageRequester: Pick<PageRequester, 'requestAdvert'>,
    private readonly permissionRecordsPath: string,
    private readonly settings: AdvertLoopSettings,
    private readonly now: () => Date = () => new Date()
  ) {
    super('Advert pages are checked again within a minute');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    if (this.plans.length === 0 || this.rawPages.isFull) return;
    const { records, problem } = readPermissionRecords(this.permissionRecordsPath);
    if (problem !== undefined) return;

    for (const plan of this.plans) {
      if (this.stopped || this.rawPages.isFull) return;
      await this.tryOne(plan, records);
    }
  }

  private async tryOne(plan: AdvertPlan, records: ReturnType<typeof readPermissionRecords>['records']): Promise<void> {
    const current = this.now();
    const nowIso = current.toISOString();
    const today = nowIso.slice(0, 10);

    if (!arePhotosAllowed(records, advertPrefixUrl(plan), today)) return;

    let site = await this.advertPages.ensureSite(plan.domain, today);
    if (site.state !== 'proving' && site.state !== 'running') return;

    const timedOut = await this.advertPages.markUnanswered(
      plan.domain,
      new Date(current.getTime() - this.settings.unansweredAfterMs).toISOString(),
      nowIso,
      nextUtcDayStart(current),
      new Date(current.getTime() + this.settings.retryAfterMs).toISOString(),
      this.settings.maxTries
    );
    if (timedOut > 0) {
      logAdvertOutcome('none', advertPrefixUrl(plan), 'none', 'no_answer_wait', null, null);
      return;
    }

    site = (await this.advertPages.site(plan.domain)) ?? site;
    if (site.waitUntil && nowIso < site.waitUntil) return;
    if (await this.advertPages.hasUnanswered(plan.domain)) return;
    if (site.state === 'proving' && site.openedInBatch >= plan.firstBatch) return;
    if (site.lastRequestedAt && current.getTime() - Date.parse(site.lastRequestedAt) < plan.paceMs) return;
    if (site.day === today && site.opened >= plan.dailyLimit) return;

    const due = await this.advertPages.nextDue(plan.domain, nowIso);
    if (!due) return;

    const requestUrl = canonicalAdvertUrl(due.url, plan);
    if (!requestUrl || !arePhotosAllowed(records, requestUrl, today)) return;

    await this.advertPages.recordRequest(plan.domain, due.advertId, nowIso, today);

    try {
      const refusal = await this.pageRequester.requestAdvert(requestUrl, plan.actions, {
        id: due.advertId,
        requestedAt: nowIso,
      });
      if (refusal !== null) {
        await this.advertPages.recordAnswer(plan.domain, due.advertId, {
          answeredAt: nowIso,
          problem: 'failed',
          photos: null,
          retryAt: new Date(current.getTime() + this.settings.retryAfterMs).toISOString(),
          maxTries: this.settings.maxTries,
        });
        logAdvertOutcome('none', requestUrl, due.advertId, 'refused', null, null);
      }
    } catch {
      await this.advertPages.recordAnswer(plan.domain, due.advertId, {
        answeredAt: nowIso,
        problem: 'failed',
        photos: null,
        retryAt: new Date(current.getTime() + this.settings.retryAfterMs).toISOString(),
        maxTries: this.settings.maxTries,
      });
      logAdvertOutcome('none', requestUrl, due.advertId, 'request_failed', null, null);
    }
  }
}

function canonicalAdvertUrl(rawUrl: string, plan: AdvertPlan): string | null {
  if (!URL.canParse(rawUrl)) return null;
  const parsed = new URL(rawUrl);
  const prefix = plan.pathPrefix.replace(/\/?$/, '/');
  if (parsed.pathname !== plan.pathPrefix && !parsed.pathname.startsWith(prefix)) return null;
  parsed.protocol = 'https:';
  parsed.hostname = plan.host;
  return parsed.toString();
}

function nextUtcDayStart(current: Date): string {
  const next = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate() + 1));
  return next.toISOString();
}
