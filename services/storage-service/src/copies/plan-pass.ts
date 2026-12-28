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

export interface StoredCopy extends PhotoId {
  copyId: string;
  state: 'copied' | 'deleting';
  bytes: number;
}

export interface CopySnapshot {
  photos: PhotoToCopy[];
  searches: { site: string; listingId: string; search: string }[];
  takenDown: ListedPhoto[];
  copies: StoredCopy[];
  failures: (PhotoId & { nextTryAt: string })[];
  pausedSites: { site: string; retryAt: string }[];
  storedBytes: number;
}

export interface CopyPlan {
  toDelete: StoredCopy[];
  lanes: { host: string; photos: PhotoToCopy[] }[];
  waiting: Map<string, number>;
}

const WHOLE_LISTING = '';

export function planPass(snapshot: CopySnapshot, permitted: Set<string> | undefined, now: Date): CopyPlan {
  const moment = now.toISOString();
  const shown = photosNotTakenDown(snapshot);
  const toCopy = photosPermitted(shown, snapshot, permitted ?? new Set());
  const wanted = new Set((permitted ? toCopy : shown).map(idOf));
  const paused = new Set(snapshot.pausedSites.filter(({ retryAt }) => retryAt > moment).map(({ site }) => site));
  const failedBefore = new Set(snapshot.failures.map(idOf));
  const notYetDue = new Set(snapshot.failures.filter(({ nextTryAt }) => nextTryAt > moment).map(idOf));

  const waiting = photosWithoutCopy(toCopy, snapshot);
  const due = waiting.filter((photo) => !paused.has(photo.site) && !notYetDue.has(idOf(photo)));
  const failedLast = [
    ...due.filter((photo) => !failedBefore.has(idOf(photo))),
    ...due.filter((photo) => failedBefore.has(idOf(photo))),
  ];
  const lanes = groupBy(failedLast, ({ url }) => hostOf(url));
  const bySite = groupBy(waiting, ({ site }) => site);
  return {
    toDelete: snapshot.copies.filter((copy) => copy.state === 'deleting' || !wanted.has(idOf(copy))),
    lanes: [...lanes].map(([host, photos]) => ({ host, photos })),
    waiting: new Map([...bySite].map(([site, photos]) => [site, photos.length])),
  };
}

function photosNotTakenDown({ photos, takenDown }: CopySnapshot): PhotoToCopy[] {
  const removed = new Set(takenDown.map(listedIdOf));
  return photos.filter((photo) => !removed.has(listedIdOf(photo)) && !removed.has(listingIdOf(photo)));
}

function photosPermitted(
  photos: PhotoToCopy[],
  { searches }: CopySnapshot,
  permitted: Set<string>,
): PhotoToCopy[] {
  const listings = new Set(searches.filter(({ search }) => permitted.has(search)).map(listingIdOf));
  return photos.filter((photo) => listings.has(listingIdOf(photo)));
}

function photosWithoutCopy(photos: PhotoToCopy[], { copies }: CopySnapshot): PhotoToCopy[] {
  const done = new Set(copies.filter(({ state }) => state === 'copied').map(idOf));
  const missing = photos.filter((photo) => !done.has(idOf(photo)));
  const oneByPhoto = new Map(
    missing.sort((some, other) => other.position - some.position).map((photo) => [idOf(photo), photo]),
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

function listingIdOf({ site, listingId }: { site: string; listingId: string }): string {
  return listedIdOf({ site, listingId, key: WHOLE_LISTING });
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
