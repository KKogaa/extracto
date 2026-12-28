import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { includesDay, photoCopyDates, readPermissionRecords } from '../permissions/permitted-dates';
import type { OperatorNotice } from '../services/alert-channel';
import { PassLoop } from '../services/pass-loop';
import type { TursoCopyStore } from '../turso/copy-store';
import { CopyRound } from './copy-round';
import { BUSY, type DownloadedPhoto, type Refusal } from './download-photo';
import { makeCopies, type CopyFile, type ImageRules } from './make-copies';
import { planPass, type PhotoToCopy } from './plan-pass';
import type { R2Bucket } from './r2-bucket';

export interface CopyPassSettings {
  images: ImageRules;
  passIntervalMs: number;
  paceMs: number;
  retryAfterMs: number;
  maxBusyInARow: number;
  maxStoredBytes: number;
  abandonedAfterMs: number;
}

export interface CopyPassParts {
  store: Pick<
    TursoCopyStore,
    | 'permittedSearches'
    | 'abandonUploads'
    | 'snapshot'
    | 'isStillWanted'
    | 'startCopy'
    | 'finishCopy'
    | 'saveFailure'
    | 'pauseSite'
  >;
  bucket: Pick<R2Bucket, 'put'>;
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
  private readonly now: () => Date;
  private readonly wait: (ms: number) => Promise<unknown>;
  private lastPicture: Promise<unknown> = Promise.resolve();
  private warnedOn?: string;

  constructor(
    private readonly parts: CopyPassParts,
    private readonly settings: CopyPassSettings,
  ) {
    super('Photos are copied again at the next pass');
    this.now = parts.now ?? (() => new Date());
    this.wait = parts.wait ?? sleep;
  }

  start(): void {
    this.repeat(this.settings.passIntervalMs);
    this.request();
  }

  protected async pass(): Promise<void> {
    const { store } = this.parts;
    const { passIntervalMs, maxStoredBytes, abandonedAfterMs } = this.settings;
    const startedAt = this.now();
    const searches = this.stillPermitted(await store.permittedSearches(this.today()));
    if (searches.length === 0) return console.log('No photo is copied: no search permits it today');

    await store.abandonUploads(new Date(startedAt.getTime() - abandonedAfterMs), startedAt);
    const snapshot = await store.snapshot(searches);
    const { lanes, waiting } = planPass(snapshot, startedAt);
    const round = new CopyRound(waiting, snapshot.storedBytes, maxStoredBytes, startedAt.getTime() + passIntervalMs);
    this.busyInARow.clear();
    await Promise.all(lanes.map(({ host, photos }) => this.copyLane(host, photos, searches, round)));

    round.log();
    if (round.isFull) await this.warnFull();
    if (round.failure !== undefined) throw round.failure;
  }

  private async copyLane(host: string, photos: PhotoToCopy[], searches: string[], round: CopyRound): Promise<void> {
    try {
      for (const photo of photos) {
        if (this.canCopy(photo, round)) await this.copy(host, photo, searches, round);
      }
    } catch (error) {
      round.failure ??= error;
    }
  }

  private async copy(host: string, photo: PhotoToCopy, searches: string[], round: CopyRound): Promise<void> {
    await this.waitForTurn(host);
    if (!this.canCopy(photo, round)) return;
    if (!(await this.isStillWanted(photo, searches))) return round.addUnwanted(photo.site);

    this.nextTurns.set(host, this.now().getTime() + this.settings.paceMs);
    const downloaded = await this.parts.download(photo.url, photo.site);
    if ('refused' in downloaded) return this.refuse(photo, downloaded.refused, round);
    this.busyInARow.delete(photo.site);

    const files = await this.oneAtATime(() => makeCopies(downloaded, this.settings.images));
    if ('refused' in files) return this.refuse(photo, files.refused, round);
    if (!(await this.isStillWanted(photo, searches))) return round.addUnwanted(photo.site);
    await this.keep(photo, files, round);
  }

  private isStillWanted(photo: PhotoToCopy, searches: string[]): Promise<boolean> {
    return this.parts.store.isStillWanted(photo, this.stillPermitted(searches));
  }

  private async keep(photo: PhotoToCopy, files: CopyFile[], round: CopyRound): Promise<void> {
    const { store, bucket } = this.parts;
    const copyId = randomBytes(16).toString('hex');
    const bytes = files.reduce((total, file) => total + file.bytes.length, 0);
    await store.startCopy(copyId, photo, bytes, this.now());
    round.addStored(bytes);
    for (const file of files) await bucket.put(`${copyId}/${file.name}`, file.bytes, file.type);
    await store.finishCopy(copyId, photo, this.now());
    round.addCopied(photo.site);
  }

  private async refuse(photo: PhotoToCopy, reason: string, round: CopyRound): Promise<void> {
    const { store } = this.parts;
    const nextTryAt = new Date(this.now().getTime() + this.settings.retryAfterMs);
    round.addRefused(photo.site, reason);
    if (SITE_REFUSALS.includes(reason)) {
      round.stopSite(photo.site, reason);
      await store.pauseSite(photo.site, this.today(), nextTryAt);
    }
    if (this.countBusy(photo.site, reason) >= this.settings.maxBusyInARow) round.stopSite(photo.site, reason);
    await store.saveFailure(photo, reason, nextTryAt);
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

  private stillPermitted(searches: string[]): string[] {
    const { records } = readPermissionRecords(this.parts.recordsPath);
    const open = photoCopyDates(records, searches).filter((range) => includesDay(range, this.today()));
    return [...new Set(open.map(({ search }) => search))];
  }

  private async warnFull(): Promise<void> {
    if (this.warnedOn === this.today()) return;
    const limit = this.settings.maxStoredBytes / 1_000_000_000;
    this.warnedOn = this.today();
    try {
      await this.parts.notice.send(`Extracto stopped copying photos: the copies reached the limit of ${limit} GB`);
    } catch (error) {
      console.error('The operator was not told that the copies are full:', (error as Error).name);
    }
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }
}
