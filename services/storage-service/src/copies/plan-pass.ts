export interface PhotoId {
  site: string;
  key: string;
}

interface ListedPhoto extends PhotoId {
  listingId: string;
}

export interface PhotoToCopy extends ListedPhoto {
  url: string;
  position: number;
}

export interface CopySnapshot {
  photos: PhotoToCopy[];
  takenDown: ListedPhoto[];
  copied: PhotoId[];
  failures: (PhotoId & { nextTryAt: string })[];
  pausedSites: { site: string; retryAt: string }[];
  storedBytes: number;
}

export interface CopyPlan {
  lanes: { host: string; photos: PhotoToCopy[] }[];
  waiting: Map<string, number>;
}

const WHOLE_LISTING = '';

export function planPass(snapshot: CopySnapshot, now: Date): CopyPlan {
  const moment = now.toISOString();
  const paused = new Set(snapshot.pausedSites.filter(({ retryAt }) => retryAt > moment).map(({ site }) => site));
  const failedBefore = new Set(snapshot.failures.map(idOf));
  const notYetDue = new Set(snapshot.failures.filter(({ nextTryAt }) => nextTryAt > moment).map(idOf));

  const waiting = photosWithoutCopy(snapshot);
  const due = waiting.filter((photo) => !paused.has(photo.site) && !notYetDue.has(idOf(photo)));
  const failedLast = [
    ...due.filter((photo) => !failedBefore.has(idOf(photo))),
    ...due.filter((photo) => failedBefore.has(idOf(photo))),
  ];
  const lanes = groupBy(failedLast, ({ url }) => hostOf(url));
  const bySite = groupBy(waiting, ({ site }) => site);
  return {
    lanes: [...lanes].map(([host, photos]) => ({ host, photos })),
    waiting: new Map([...bySite].map(([site, photos]) => [site, photos.length])),
  };
}

function photosWithoutCopy({ photos, takenDown, copied }: CopySnapshot): PhotoToCopy[] {
  const removed = new Set(takenDown.map(listedIdOf));
  const done = new Set(copied.map(idOf));
  const wanted = photos.filter(
    (photo) =>
      !done.has(idOf(photo)) &&
      !removed.has(listedIdOf(photo)) &&
      !removed.has(listedIdOf({ ...photo, key: WHOLE_LISTING })),
  );
  const oneByPhoto = new Map(
    wanted.sort((some, other) => other.position - some.position).map((photo) => [idOf(photo), photo]),
  );
  return [...oneByPhoto.values()].sort((some, other) => some.position - other.position);
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : '';
}

function idOf({ site, key }: PhotoId): string {
  return JSON.stringify([site, key]);
}

function listedIdOf({ site, listingId, key }: ListedPhoto): string {
  return JSON.stringify([site, listingId, key]);
}

function groupBy<Item>(items: Item[], keyOf: (item: Item) => string): Map<string, Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item)) ?? [];
    group.push(item);
    groups.set(keyOf(item), group);
  }
  return groups;
}
