import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { includesDay, photoCopyDates, readPermissionRecords } from '../permissions/permitted-dates';
import type { OperatorNotice } from '../services/alert-channel';
import { PassLoop } from '../services/pass-loop';
import type { TursoCopyStore } from '../turso/copy-store';
import { checkBatch } from './check-batch';
import { CopyDeleter, type CopyDeleterSettings } from './copy-deleter';
import { CopyRound, type FinishedBatch } from './copy-round';
import { formatBytes, summarizeSites } from './copy-status';
import { BUSY, type DownloadedPhoto, type Refusal } from './download-photo';
import { hashStoredCopies } from './hash-copies';
import { copyFileNames, makeCopies, type CopyFile, type ImageRules } from './make-copies';
import { HASHED_FILE, lookOf } from './picture-hash';
import { hostOf, planPass, type PhotoToCopy, type PlanRules, type SitePlan } from './plan-pass';
import type { R2Bucket } from './r2-bucket';
import { tellOperator } from './tell-operator';

export interface CopyPassSettings extends CopyDeleterSettings, PlanRules {
  images: ImageRules;
  passIntervalMs: number;
  paceMs: number;
  retryAfterMs: number;
  maxBusyInARow: number;
  maxStoredBytes: number;
  abandonedAfterMs: number;
  batchMinShare: number;
  batchRatioTolerance: number;
  hashesPerPass: number;
}

export interface CopyPassParts {
  store: Pick<
    TursoCopyStore,
    | 'abandonUploads'
    | 'snapshot'
    | 'isStillWanted'
    | 'startCopy'
    | 'finishCopy'
    | 'saveFailure'
    | 'recordDownload'
    | 'pauseSite'
    | 'stopSite'
    | 'resumeSite'
    | 'finishBatch'
    | 'forgetSite'
    | 'markDeleting'
    | 'forget'
    | 'copyIds'
    | 'copiesWithoutLook'
    | 'saveLooks'
  >;
  bucket: Pick<R2Bucket, 'put' | 'get' | 'delete' | 'list'>;
  download: (url: string, site: string) => Promise<DownloadedPhoto | Refusal>;
  notice: OperatorNotice;
  recordsPath: string;
  now?: () => Date;
  wait?: (ms: number) => Promise<unknown>;
}

const SITE_REFUSALS = ['status 403', 'status 429'];

export class CopyPass extends PassLoop {
  private readonly nextTurns = new Map<string, number>();
  private readonly busyInARow = new Map<string, number>();
  private readonly deleter: CopyDeleter;
  private readonly now: () => Date;
  private readonly wait: (ms: number) => Promise<unknown>;
  private lastPicture: Promise<unknown> = Promise.resolve();
  private warnedOn?: string;
  private orphansCheckedOn?: string;
  private dailyLoggedOn?: string;

  constructor(
    private readonly parts: CopyPassParts,
    private readonly settings: CopyPassSettings,
  ) {
    super('Photos are copied again at the next pass');
    this.now = parts.now ?? (() => new Date());
    this.wait = parts.wait ?? sleep;
    this.deleter = new CopyDeleter(
      { ...parts, fileNames: copyFileNames(settings.images), isStopped: () => this.stopped },
      settings,
    );
  }

  start(): void {
    this.repeat(this.settings.passIntervalMs);
    this.request();
  }

  protected async pass(): Promise<void> {
    const { store } = this.parts;
    const { passIntervalMs, maxStoredBytes, abandonedAfterMs } = this.settings;
    const startedAt = this.now();
    await store.abandonUploads(new Date(startedAt.getTime() - abandonedAfterMs), startedAt);
    const snapshot = await store.snapshot(this.today());
    const permitted = this.stillPermitted(snapshot.searches.map(({ search }) => search));
    const { toDelete, sitesToForget, lanes, waiting, sites } = planPass(snapshot, permitted, startedAt, this.settings);
    if (!permitted) console.log('No photo is copied, and no permission counts as ended: the permission file cannot be used');
    if (permitted?.size === 0) console.log('No photo is copied: no search permits it today');

    const freedBytes = await this.deleter.deleteCopies(toDelete, startedAt);
    if (!this.stopped) {
      for (const site of sitesToForget) await store.forgetSite(site);
    }
    const storedBytes = snapshot.storedBytes - freedBytes;
    const lanesBySite = countLanesBySite(lanes);
    const round = new CopyRound(waiting, storedBytes, maxStoredBytes, startedAt.getTime() + passIntervalMs, sites, lanesBySite);
    const searches = [...(permitted ?? [])];
    this.busyInARow.clear();
    await this.probeWaitingSites(sites, searches, round);
    await Promise.all([
      this.hashStored(),
      ...lanes.map(({ host, photos }) => this.copyLane(host, photos, searches, round)),
    ]);

    round.log();
    await this.finishBatches(round);
    if (round.isFull) await this.warnFull();
    if (round.failure !== undefined) throw round.failure;
    await this.logDailyOnceADay(permitted);
    await this.deleteOrphansOnceADay();
  }

  private hashStored(): Promise<void> {
    const { store, bucket } = this.parts;
    const parts = { store, bucket, oneAtATime: this.oneAtATime.bind(this), isStopped: () => this.stopped };
    return hashStoredCopies(parts, this.settings.hashesPerPass);
  }

  private async probeWaitingSites(
    sites: Map<string, SitePlan>,
    searches: string[],
    round: CopyRound,
  ): Promise<void> {
    const probes = [...sites.values()].flatMap((plan) => (plan.probePhoto ? [plan.probePhoto] : []));
    try {
      for (const photo of probes) {
        if (this.canCopy(photo, round)) await this.copy(hostOf(photo.url), photo, searches, round);
      }
    } catch (error) {
      round.failure ??= error;
    }
  }

  private async finishBatches(round: CopyRound): Promise<void> {
    const { store, bucket, notice } = this.parts;
    const { images, batchMinShare, batchRatioTolerance, retryAfterMs } = this.settings;
    for (const batch of round.finishedBatches()) {
      await this.finishOneBatch(batch, { store, bucket, notice, images, batchMinShare, batchRatioTolerance, retryAfterMs });
    }
  }

  private async finishOneBatch(
    batch: FinishedBatch,
    deps: {
      store: CopyPassParts['store'];
      bucket: CopyPassParts['bucket'];
      notice: OperatorNotice;
      images: ImageRules;
      batchMinShare: number;
      batchRatioTolerance: number;
      retryAfterMs: number;
    },
  ): Promise<void> {
    const result = batch.hadSiteRefusal
      ? 'failed'
      : await checkBatch(deps.bucket, batch, {
          images: deps.images,
          minShare: deps.batchMinShare,
          ratioTolerance: deps.batchRatioTolerance,
        });
    const now = this.now();
    const pauseUntil = batch.hadSiteRefusal ? new Date(now.getTime() + deps.retryAfterMs) : undefined;
    await deps.store.finishBatch(batch.site, this.today(), result, now, pauseUntil);
    console.log(
      JSON.stringify({
        event: 'photo_copy_batch',
        site: batch.site,
        copied: batch.copyIds.length,
        target: batch.target,
        refused: batch.refused,
        storedBytes: batch.storedBytes,
        result,
      }),
    );
    const refused = formatRefused(batch.refused);
    await tellOperator(
      deps.notice,
      `Photo copy batch for ${batch.site}: ${result} (${batch.copyIds.length}/${batch.target} copied, refused: ${refused}, space: ${formatBytes(batch.storedBytes)})`,
    );
  }

  private async logDailyOnceADay(permitted: Set<string> | undefined): Promise<void> {
    if (this.stopped || this.dailyLoggedOn === this.today()) return;
    const now = this.now();
    const snapshot = await this.parts.store.snapshot(this.today());
    const statuses = summarizeSites(snapshot, permitted, now, this.settings);
    for (const status of statuses) {
      console.log(JSON.stringify({ event: 'photo_copy_daily', ...status }));
    }
    this.dailyLoggedOn = this.today();
  }

  private async deleteOrphansOnceADay(): Promise<void> {
    if (this.stopped || this.orphansCheckedOn === this.today()) return;
    await this.deleter.deleteOrphans(this.now());
    this.orphansCheckedOn = this.today();
  }

  private async copyLane(host: string, photos: PhotoToCopy[], searches: string[], round: CopyRound): Promise<void> {
    const laneSites = new Set(photos.map(({ site }) => site));
    const unfinished = new Set<string>();
    try {
      for (const photo of photos) {
        if (!this.canCopy(photo, round)) {
          unfinished.add(photo.site);
          continue;
        }
        await this.copy(host, photo, searches, round);
      }
    } catch (error) {
      round.failure ??= error;
      for (const site of laneSites) unfinished.add(site);
    }
    for (const site of laneSites) round.finishLane(site, !unfinished.has(site));
  }

  private async copy(host: string, photo: PhotoToCopy, searches: string[], round: CopyRound): Promise<void> {
    await this.waitForTurn(host);
    if (!this.canCopy(photo, round)) return;
    if (!(await this.isStillWanted(photo, searches))) return round.addUnwanted(photo.site);

    this.nextTurns.set(host, this.now().getTime() + this.settings.paceMs);
    await this.parts.store.recordDownload(photo.site, this.today());
    const downloaded = await this.parts.download(photo.url, photo.site);
    if ('refused' in downloaded) return this.refuse(photo, downloaded.refused, round);

    if (round.isProbing(photo.site)) {
      round.clearProbing(photo.site);
      await this.parts.store.resumeSite(photo.site);
    }
    this.busyInARow.delete(photo.site);

    const files = await this.oneAtATime(() => makeCopies(downloaded, this.settings.images));
    if ('refused' in files) return this.refuse(photo, files.refused, round);
    if (!(await this.isStillWanted(photo, searches))) return round.addUnwanted(photo.site);
    await this.keep(photo, files, round);
  }

  private isStillWanted(photo: PhotoToCopy, searches: string[]): Promise<boolean> {
    return this.parts.store.isStillWanted(photo, [...(this.stillPermitted(searches) ?? [])]);
  }

  private async keep(photo: PhotoToCopy, files: CopyFile[], round: CopyRound): Promise<void> {
    const { store, bucket } = this.parts;
    const copyId = randomBytes(16).toString('hex');
    const bytes = files.reduce((total, file) => total + file.bytes.length, 0);
    await store.startCopy(copyId, photo, bytes, this.now());
    round.addStored(bytes);
    for (const file of files) await bucket.put(`${copyId}/${file.name}`, file.bytes, file.type);
    const hashed = files.find(({ name }) => name === HASHED_FILE);
    const look = await this.oneAtATime(() => lookOf(hashed?.bytes));
    await store.finishCopy(copyId, photo, look, this.now());
    round.addCopied(photo.site, copyId);
  }

  private async refuse(photo: PhotoToCopy, reason: string, round: CopyRound): Promise<void> {
    const { store } = this.parts;
    const nextTryAt = new Date(this.now().getTime() + this.settings.retryAfterMs);
    const isSiteRefusal = SITE_REFUSALS.includes(reason);
    const wasProbing = round.isProbing(photo.site);
    round.addRefused(photo.site, reason, isSiteRefusal);

    if (isSiteRefusal) {
      await this.handleSiteRefusal(photo.site, reason, wasProbing, nextTryAt, round);
      await store.saveFailure(photo, reason, nextTryAt);
      return;
    }

    if (wasProbing && reason === BUSY) {
      round.stopSite(photo.site, reason);
      await store.saveFailure(photo, reason, nextTryAt);
      return;
    }

    if (wasProbing) {
      round.clearProbing(photo.site);
      await store.resumeSite(photo.site);
    }

    if (this.countBusy(photo.site, reason) >= this.settings.maxBusyInARow) round.stopSite(photo.site, reason);
    await store.saveFailure(photo, reason, nextTryAt);
  }

  private async handleSiteRefusal(
    site: string,
    reason: string,
    wasProbing: boolean,
    nextTryAt: Date,
    round: CopyRound,
  ): Promise<void> {
    round.stopSite(site, reason);
    if (!wasProbing) {
      await this.parts.store.pauseSite(site, this.today(), nextTryAt);
      return;
    }
    round.clearProbing(site);
    await this.parts.store.stopSite(site, this.today());
    await tellOperator(
      this.parts.notice,
      `Extracto stopped copying photos for ${site}: it refused again with ${reason}. Start it with photo-copies-cli.js start ${site}`,
    );
  }

  private countBusy(site: string, reason: string): number {
    const count = reason === BUSY ? (this.busyInARow.get(site) ?? 0) + 1 : 0;
    this.busyInARow.set(site, count);
    return count;
  }

  private async waitForTurn(host: string): Promise<void> {
    const now = this.now().getTime();
    await this.wait(Math.max(0, (this.nextTurns.get(host) ?? now) - now));
  }

  private oneAtATime<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.lastPicture.then(work);
    this.lastPicture = result.catch(() => undefined);
    return result;
  }

  private canCopy({ site }: PhotoToCopy, round: CopyRound): boolean {
    return !this.stopped && round.canCopy(site, this.now());
  }

  private stillPermitted(searches: string[]): Set<string> | undefined {
    const { records, problem } = readPermissionRecords(this.parts.recordsPath);
    if (problem !== undefined) return undefined;
    const open = photoCopyDates(records, [...new Set(searches)]).filter((range) => includesDay(range, this.today()));
    return new Set(open.map(({ search }) => search));
  }

  private async warnFull(): Promise<void> {
    if (this.warnedOn === this.today()) return;
    const limit = this.settings.maxStoredBytes / 1_000_000_000;
    this.warnedOn = this.today();
    const text = `Extracto stopped copying photos: the copies reached the limit of ${limit} GB`;
    await tellOperator(this.parts.notice, text);
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }
}

function countLanesBySite(lanes: { host: string; photos: PhotoToCopy[] }[]): Map<string, number> {
  const counts = new Map<string, number>();
  const sites = lanes.flatMap(({ photos }) => [...new Set(photos.map(({ site }) => site))]);
  for (const site of sites) counts.set(site, (counts.get(site) ?? 0) + 1);
  return counts;
}

function formatRefused(refused: Record<string, number>): string {
  const entries = Object.entries(refused);
  return entries.length === 0 ? 'none' : entries.map(([reason, count]) => `${reason}: ${count}`).join(', ');
}
