import { advertPrefixUrl, type AdvertPlan } from '../advert-pages/plan';
import { PassLoop } from '../services/pass-loop';
import type { TursoAdvertPageStore } from '../turso/advert-page-store';
import type { TursoPermissionStore } from '../turso/permission-store';
import type { TursoPhotoStore } from '../turso/photo-store';
import {
  arePhotosAllowed,
  areSameDates,
  includesDay,
  permittedDates,
  photoCopyDates,
  photoDates,
  readPermissionRecords,
  type PermissionRecord,
  type PermittedDates,
} from './permitted-dates';

export interface AdvertPermissionCleanup {
  plans: readonly AdvertPlan[];
  advertPages: Pick<TursoAdvertPageStore, 'purgeSite'>;
  purgeAdvert: TursoPhotoStore['purgeAdvert'];
}

export class PermissionCheck extends PassLoop {
  private lastProblem?: string;
  private purgedFor?: string;
  private clearedAdvertsFor?: string;
  private refreshedFor?: string;

  constructor(
    private readonly store: Pick<TursoPermissionStore, 'read' | 'replace' | 'rebuildCache'>,
    private readonly photoStores: readonly Pick<TursoPhotoStore, 'purge'>[],
    private readonly recordsPath: string,
    private readonly now: () => Date = () => new Date(),
    private readonly advertCleanup?: AdvertPermissionCleanup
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

    if (problem === undefined) {
      await this.purgePhotos(photos);
      await this.purgeDisallowedAdverts(records);
    }
  }

  private async purgePhotos(photos: PermittedDates[]): Promise<void> {
    const today = this.now().toISOString().slice(0, 10);
    const open = photos.filter((range) => includesDay(range, today)).map(({ search }) => search);
    const allowed = JSON.stringify([...new Set(open)].sort());
    if (allowed === this.purgedFor) return;

    const purged = await Promise.all(this.photoStores.map((store) => store.purge(today)));
    const deleted = purged.reduce((total, count) => total + count, 0);
    this.purgedFor = allowed;
    if (deleted > 0) console.log(`Photo addresses deleted because their permission ended: ${deleted}`);
  }

  private async purgeDisallowedAdverts(records: PermissionRecord[]): Promise<void> {
    if (!this.advertCleanup || this.advertCleanup.plans.length === 0) return;
    const today = this.now().toISOString().slice(0, 10);
    const disallowed = this.advertCleanup.plans.filter(
      (plan) => !arePhotosAllowed(records, advertPrefixUrl(plan), today)
    );
    const key = JSON.stringify(disallowed.map((plan) => plan.domain).sort());
    if (key === this.clearedAdvertsFor) return;

    for (const plan of disallowed) {
      const photosDeleted = await this.advertCleanup.purgeAdvert(plan.domain);
      const pagesDeleted = await this.advertCleanup.advertPages.purgeSite(plan.domain);
      if (photosDeleted > 0 || pagesDeleted > 0) {
        console.log(
          `Advert data deleted for ${plan.domain} because its advert path is not permitted: ${photosDeleted} photos, ${pagesDeleted} pages`
        );
      }
    }
    this.clearedAdvertsFor = key;
  }
}
