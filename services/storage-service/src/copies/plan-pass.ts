export interface PhotoId {
  site: string;
  key: string;
}

interface ListedPhoto extends PhotoId {
  listingId: string;
}

export interface PhotoToCopy extends ListedPhoto {
  homeId: string;
  url: string;
  position: number;
  addedAt: string | null;
  lastSeenAt: string;
}

export interface StoredCopy extends PhotoId {
  copyId: string;
  state: 'copied' | 'deleting';
  bytes: number;
}

export interface PhotoFailure extends PhotoId {
  tries: number;
  reason: string;
  nextTryAt: string;
}

export interface CopySite {
  site: string;
  day: string;
  downloads: number;
  state: 'running' | 'waiting' | 'stopped';
  retryAt: string | null;
  batchDoneAt: string | null;
  batchResult: 'passed' | 'failed' | null;
}

export interface CopySnapshot {
  photos: PhotoToCopy[];
  searches: { site: string; listingId: string; search: string }[];
  takenDown: ListedPhoto[];
  copies: StoredCopy[];
  failures: PhotoFailure[];
  sites: CopySite[];
  storedBytes: number;
}

export interface PlanRules {
  dailyLimit: number;
  maxTries: number;
  newPhotoWindowMs: number;
  batchSize: number;
  checkedUntil: string;
}

export type SiteHold = 'batch-wait' | 'batch-failed' | 'stopped' | 'waiting' | 'daily-limit';

export interface SitePlan {
  inBatch: boolean;
  batchTarget: number;
  batchPendingRetry: boolean;
  existingCopyIds: string[];
  probing: boolean;
  probePhoto?: PhotoToCopy;
  remainingDownloads: number;
  waiting: number;
  leftOut: number;
  held?: SiteHold;
}

export interface CopyPlan {
  toDelete: StoredCopy[];
  sitesToForget: string[];
  lanes: { host: string; photos: PhotoToCopy[] }[];
  waiting: Map<string, number>;
  sites: Map<string, SitePlan>;
}

const WHOLE_LISTING = '';

export function planPass(
  snapshot: CopySnapshot,
  permitted: Set<string> | undefined,
  now: Date,
  rules: PlanRules,
): CopyPlan {
  const moment = now.toISOString();
  const today = moment.slice(0, 10);
  const newSince = new Date(now.getTime() - rules.newPhotoWindowMs).toISOString();
  const shown = photosNotTakenDown(snapshot);
  const permittedSearches = permitted ?? new Set<string>();
  const toCopy = photosPermitted(shown, snapshot, permittedSearches);
  const wanted = new Set((permitted ? toCopy : shown).map(idOf));
  const toDelete = snapshot.copies.filter((copy) => copy.state === 'deleting' || !wanted.has(idOf(copy)));
  const failuresByPhoto = new Map(snapshot.failures.map((failure) => [idOf(failure), failure]));
  const siteRows = new Map(snapshot.sites.map((row) => [row.site, row]));
  const missingBySite = groupBy(photosWithoutCopy(toCopy, snapshot), ({ site }) => site);
  const copiesBySite = groupBy(
    snapshot.copies.filter(({ state }) => state === 'copied'),
    ({ site }) => site,
  );
  const sitesToForget = findSitesToForget(snapshot, permitted, toDelete);
  const sites = new Map<string, SitePlan>();
  const scheduled: PhotoToCopy[] = [];
  const waiting = new Map<string, number>();

  for (const [site, photos] of missingBySite) {
    const row = siteRows.get(site);
    const existingCopyIds = (copiesBySite.get(site) ?? []).map(({ copyId }) => copyId);
    const sitePlan = planSite(photos, row, existingCopyIds, failuresByPhoto, moment, today, newSince, rules);
    sites.set(site, sitePlan.plan);
    if (sitePlan.plan.waiting > 0) waiting.set(site, sitePlan.plan.waiting);
    scheduled.push(...sitePlan.photos);
  }

  const ordered = orderScheduled(scheduled, failuresByPhoto, newSince);
  const lanes = groupBy(ordered, ({ url }) => hostOf(url));
  return {
    toDelete,
    sitesToForget,
    lanes: [...lanes].map(([host, photos]) => ({ host, photos })),
    waiting,
    sites,
  };
}

function planSite(
  photos: PhotoToCopy[],
  row: CopySite | undefined,
  existingCopyIds: string[],
  failuresByPhoto: Map<string, PhotoFailure>,
  moment: string,
  today: string,
  newSince: string,
  rules: PlanRules,
): { plan: SitePlan; photos: PhotoToCopy[] } {
  const unique = dedupeForQueue(photos);
  const leftOutPhotos = unique.filter((photo) => (failuresByPhoto.get(idOf(photo))?.tries ?? 0) >= rules.maxTries);
  const activeUnique = unique.filter((photo) => (failuresByPhoto.get(idOf(photo))?.tries ?? 0) < rules.maxTries);
  const notYetDueCount = activeUnique.filter((photo) => {
    const failure = failuresByPhoto.get(idOf(photo));
    return Boolean(failure && failure.nextTryAt > moment);
  }).length;
  const active = photos.filter((photo) => (failuresByPhoto.get(idOf(photo))?.tries ?? 0) < rules.maxTries);
  const leftOut = leftOutPhotos.length;
  const waiting = activeUnique.length;
  const downloadsToday = row?.day === today ? row.downloads : 0;
  const remainingDownloads = Math.max(0, rules.dailyLimit - downloadsToday);
  const inBatch = !row || row.batchDoneAt === null;
  const held = holdReasonOf(row, remainingDownloads, moment, rules);
  const probing = !held && row?.state === 'waiting' && row.retryAt !== null && row.retryAt <= moment;

  if (held) {
    return {
      plan: {
        inBatch,
        batchTarget: 0,
        batchPendingRetry: false,
        existingCopyIds,
        probing: false,
        remainingDownloads,
        waiting,
        leftOut,
        held,
      },
      photos: [],
    };
  }

  const due = active.filter((photo) => {
    const failure = failuresByPhoto.get(idOf(photo));
    return !failure || failure.nextTryAt <= moment;
  });
  if (!inBatch) {
    const ordered = orderScheduled(dedupeForQueue(due), failuresByPhoto, newSince);
    const probePhoto = probing ? ordered[0] : undefined;
    return {
      plan: {
        inBatch: false,
        batchTarget: 0,
        batchPendingRetry: false,
        existingCopyIds,
        probing,
        ...(probePhoto && { probePhoto }),
        remainingDownloads,
        waiting,
        leftOut,
      },
      photos: probePhoto ? ordered.slice(1) : ordered,
    };
  }

  const batchRemaining = Math.max(0, rules.batchSize - existingCopyIds.length);
  const batchPhotos = pickBatchPhotos(due, batchRemaining, existingCopyIds.length);
  const failedSlots = Math.min(Math.max(0, batchRemaining - batchPhotos.length), notYetDueCount + leftOut);
  const batchTarget = existingCopyIds.length + batchPhotos.length + failedSlots;
  const batchPendingRetry = batchPhotos.length === 0 && notYetDueCount > 0;
  return {
    plan: {
      inBatch: true,
      batchTarget,
      batchPendingRetry,
      existingCopyIds,
      probing,
      remainingDownloads,
      waiting,
      leftOut,
    },
    photos: batchPhotos,
  };
}

function holdReasonOf(
  row: CopySite | undefined,
  remainingDownloads: number,
  moment: string,
  rules: PlanRules,
): SiteHold | undefined {
  if (row?.batchResult === 'failed') return 'batch-failed';
  if (row?.state === 'stopped') return 'stopped';
  if (row?.state === 'waiting' && row.retryAt !== null && row.retryAt > moment) return 'waiting';
  if (row?.batchDoneAt !== null && row?.batchResult === 'passed') {
    const released = rules.checkedUntil !== '' && row.batchDoneAt < rules.checkedUntil;
    if (!released) return 'batch-wait';
  }
  return remainingDownloads === 0 ? 'daily-limit' : undefined;
}

function findSitesToForget(
  snapshot: CopySnapshot,
  permitted: Set<string> | undefined,
  toDelete: StoredCopy[],
): string[] {
  if (!permitted) return [];
  const deletedIds = new Set(toDelete.map(({ copyId }) => copyId));
  const sitesWithCopies = new Set(snapshot.copies.filter(({ copyId }) => !deletedIds.has(copyId)).map(({ site }) => site));
  const sitesWithPermission = new Set(
    snapshot.searches.filter(({ search }) => permitted.has(search)).map(({ site }) => site),
  );
  return snapshot.sites
    .map(({ site }) => site)
    .filter((site) => !sitesWithCopies.has(site) && !sitesWithPermission.has(site));
}

function pickBatchPhotos(due: PhotoToCopy[], limit: number, existingCount: number): PhotoToCopy[] {
  if (limit <= 0 || due.length === 0) return [];
  const deduped = dedupeForBatch(due);
  const byHome = groupBy(deduped, ({ homeId }) => homeId);
  const homes = [...byHome.entries()]
    .map(([homeId, photos]) => ({
      homeId,
      lastSeenAt: photos.reduce((latest, { lastSeenAt }) => (lastSeenAt > latest ? lastSeenAt : latest), ''),
      photos: [...photos].sort((a, b) => a.position - b.position || a.key.localeCompare(b.key)),
    }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.homeId.localeCompare(b.homeId));

  const picked: PhotoToCopy[] = [];
  for (const home of homes) {
    if (existingCount + picked.length > 0 && picked.length + home.photos.length > limit) break;
    picked.push(...home.photos);
  }
  return picked;
}

function dedupeForBatch(photos: PhotoToCopy[]): PhotoToCopy[] {
  const best = new Map<string, PhotoToCopy>();
  for (const photo of photos) {
    const id = idOf(photo);
    const current = best.get(id);
    if (!current || photo.lastSeenAt > current.lastSeenAt || (photo.lastSeenAt === current.lastSeenAt && photo.position < current.position)) {
      best.set(id, photo);
    }
  }
  return [...best.values()];
}

function dedupeForQueue(photos: PhotoToCopy[]): PhotoToCopy[] {
  const best = new Map<string, PhotoToCopy>();
  for (const photo of photos) {
    const id = idOf(photo);
    const current = best.get(id);
    if (!current || isBetterQueueCopy(photo, current)) best.set(id, photo);
  }
  return [...best.values()];
}

function isBetterQueueCopy(candidate: PhotoToCopy, current: PhotoToCopy): boolean {
  if (candidate.position !== current.position) return candidate.position < current.position;
  const candidateAdded = candidate.addedAt ?? '';
  const currentAdded = current.addedAt ?? '';
  if (candidateAdded !== currentAdded) return candidateAdded > currentAdded;
  return candidate.lastSeenAt > current.lastSeenAt;
}

function orderScheduled(
  photos: PhotoToCopy[],
  failuresByPhoto: Map<string, PhotoFailure>,
  newSince: string,
): PhotoToCopy[] {
  const comparePhoto = (a: PhotoToCopy, b: PhotoToCopy): number => {
    const aNew = a.addedAt !== null && a.addedAt >= newSince;
    const bNew = b.addedAt !== null && b.addedAt >= newSince;
    if (aNew !== bNew) return aNew ? -1 : 1;
    if (a.position !== b.position) return a.position - b.position;
    const aAdded = a.addedAt ?? '';
    const bAdded = b.addedAt ?? '';
    if (aAdded !== bAdded) return bAdded.localeCompare(aAdded);
    if (a.lastSeenAt !== b.lastSeenAt) return b.lastSeenAt.localeCompare(a.lastSeenAt);
    return a.key.localeCompare(b.key);
  };

  return [...photos].sort((a, b) => {
    const aFail = failuresByPhoto.get(idOf(a));
    const bFail = failuresByPhoto.get(idOf(b));
    if (Boolean(aFail) !== Boolean(bFail)) return aFail ? 1 : -1;
    if (aFail && bFail) {
      if (aFail.tries !== bFail.tries) return aFail.tries - bFail.tries;
      if (aFail.nextTryAt !== bFail.nextTryAt) return aFail.nextTryAt.localeCompare(bFail.nextTryAt);
    }
    return comparePhoto(a, b);
  });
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
  return photos.filter((photo) => !done.has(idOf(photo)));
}

export function hostOf(url: string): string {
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
