import { arePhotosAllowed, readPermissionRecords } from '../permissions/permitted-dates';
import type { TursoCollectionStore } from '../turso/collection-store';
import type { TursoPhotoStore } from '../turso/photo-store';
import type { CollectionPage, FetchResult } from '../types';
import type { ListingGallery } from '../types/listing-photos.types';
import { countPhotos, type PagePhotoCounts } from './photo-counts';
import { normalizePhotos, type PhotoRules } from './photo-normalizer';

export interface PhotoSettings extends Omit<PhotoRules, 'hosts'> {
  hosts: Readonly<Record<string, readonly string[]>>;
}

export interface GalleryPage extends Pick<FetchResult, 'jobId' | 'fetchedAt'> {
  site: string;
  collection: CollectionPage;
  galleries: ListingGallery[];
}

const NO_PHOTOS = 'the page gave no photos';

export class ListingPhotosService {
  constructor(
    private readonly photoStore: Pick<TursoPhotoStore, 'save'>,
    private readonly collectionStore: Pick<TursoCollectionStore, 'recordPhotoCounts'>,
    private readonly settings: PhotoSettings,
    private readonly permissionRecordsPath: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async saveFetched(page: GalleryPage): Promise<void> {
    const counts = await this.save(page);
    await this.collectionStore.recordPhotoCounts(page.collection, counts);
  }

  async saveReprocessed(page: GalleryPage): Promise<void> {
    await this.save(page);
  }

  private async save({ jobId, fetchedAt, site, collection, galleries }: GalleryPage): Promise<PagePhotoCounts> {
    const observedAt = new Date(fetchedAt);
    const reading = normalizePhotos(galleries, { ...this.settings, hosts: this.settings.hosts[site] ?? [] });
    const allowed = await this.photoStore.save(reading.listings, observedAt, () =>
      this.isAllowed(collection.search, observedAt),
    );

    const counts: PagePhotoCounts = allowed ? countPhotos(reading) : { allowed };
    const note = counts.allowed && counts.listingsWithPhotos === 0 ? NO_PHOTOS : undefined;
    console.log(JSON.stringify({ event: 'listing_photos', jobId, ...counts, note }));
    return counts;
  }

  private isAllowed(search: string, observedAt: Date): boolean {
    const { records } = readPermissionRecords(this.permissionRecordsPath);
    return [observedAt, this.now()].every((moment) => arePhotosAllowed(records, search, dayOf(moment)));
  }
}

function dayOf(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}
