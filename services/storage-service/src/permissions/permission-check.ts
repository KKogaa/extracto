import { PassLoop } from '../services/pass-loop';
import type { TursoPermissionStore } from '../turso/permission-store';
import type { TursoPhotoStore } from '../turso/photo-store';
import {
  areSameDates,
  includesDay,
  permittedDates,
  photoCopyDates,
  photoDates,
  readPermissionRecords,
  type PermittedDates,
} from './permitted-dates';

export class PermissionCheck extends PassLoop {
  private lastProblem?: string;
  private purgedFor?: string;
  private refreshedFor?: string;

  constructor(
    private readonly store: Pick<TursoPermissionStore, 'read' | 'replace' | 'rebuildCache'>,
    private readonly photoStore: Pick<TursoPhotoStore, 'purge'>,
    private readonly recordsPath: string,
    private readonly now: () => Date = () => new Date()
  ) {
    super('The permission dates in Turso are checked again within a minute');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    const { records, problem } = readPermissionRecords(this.recordsPath);
    if (problem && problem !== this.lastProblem) console.error(`No search is permitted in Turso: ${problem}`);
    this.lastProblem = problem;

    const before = await this.store.read();
    const dates = permittedDates(records, before.searches);
    const photos = photoDates(records, before.searches);
    const copies = photoCopyDates(records, before.searches);
    const isSame = areSameDates(before.dates, dates);
    const isSameForPhotos = areSameDates(before.photoDates, photos);
    const isSameForCopies = areSameDates(before.copyDates, copies);
    if (!isSame || !isSameForPhotos || !isSameForCopies) {
      await this.store.replace(dates, photos, copies);
      this.refreshedFor = before.today;
    } else if (before.cacheDirty || this.refreshedFor !== before.today) {
      await this.store.rebuildCache();
      this.refreshedFor = before.today;
    }
    if (!isSame) console.log(`Permission dates in Turso replaced: ${before.dates.length} before, ${dates.length} now`);
    if (!isSameForPhotos) {
      console.log(`Photo dates in Turso replaced: ${before.photoDates.length} before, ${photos.length} now`);
    }
    if (!isSameForCopies) {
      console.log(`Photo copy dates in Turso replaced: ${before.copyDates.length} before, ${copies.length} now`);
    }

    if (problem === undefined) await this.purgePhotos(photos);
  }

  private async purgePhotos(photos: PermittedDates[]): Promise<void> {
    const today = this.now().toISOString().slice(0, 10);
    const open = photos.filter((range) => includesDay(range, today)).map(({ search }) => search);
    const allowed = JSON.stringify([...new Set(open)].sort());
    if (allowed === this.purgedFor) return;

    const deleted = await this.photoStore.purge(today);
    this.purgedFor = allowed;
    if (deleted > 0) console.log(`Photo addresses deleted because their permission ended: ${deleted}`);
  }
}
