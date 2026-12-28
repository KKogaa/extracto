import type { SitePlan } from './plan-pass';

interface SiteCounts {
  copied: number;
  waiting: number;
  refused: Record<string, number>;
  stopped?: string;
}

interface SiteState {
  counts: SiteCounts;
  remainingDownloads: number;
  probing: boolean;
  inBatch: boolean;
  batchTarget: number;
  batchPendingRetry: boolean;
  batchCopyIds: string[];
  hadSiteRefusal: boolean;
  lanesLeft: number;
  aborted: boolean;
}

export interface FinishedBatch {
  site: string;
  target: number;
  copyIds: string[];
  refused: Record<string, number>;
  hadSiteRefusal: boolean;
  storedBytes: number;
}

export class CopyRound {
  failure?: unknown;
  private readonly sites: Map<string, SiteState>;

  constructor(
    waiting: Map<string, number>,
    private _storedBytes: number,
    private readonly maxStoredBytes: number,
    private readonly endsAt: number,
    sitePlans: Map<string, SitePlan> = new Map(),
    lanesBySite: Map<string, number> = new Map(),
  ) {
    this.sites = new Map();
    const names = new Set([...waiting.keys(), ...sitePlans.keys()]);
    for (const site of names) {
      const plan = sitePlans.get(site);
      this.sites.set(site, {
        counts: { copied: 0, waiting: waiting.get(site) ?? plan?.waiting ?? 0, refused: {} },
        remainingDownloads: plan?.remainingDownloads ?? Number.POSITIVE_INFINITY,
        probing: plan?.probing ?? false,
        inBatch: plan?.inBatch ?? false,
        batchTarget: plan?.batchTarget ?? 0,
        batchPendingRetry: plan?.batchPendingRetry ?? false,
        batchCopyIds: [...(plan?.existingCopyIds ?? [])],
        hadSiteRefusal: false,
        lanesLeft: lanesBySite.get(site) ?? 0,
        aborted: false,
      });
    }
  }

  get storedBytes(): number {
    return this._storedBytes;
  }

  get isFull(): boolean {
    return this._storedBytes >= this.maxStoredBytes;
  }

  canCopy(site: string, now: Date): boolean {
    const state = this.stateOf(site);
    const isOver = this.failure !== undefined || this.isFull || now.getTime() >= this.endsAt;
    return !isOver && state.counts.stopped === undefined && state.remainingDownloads > 0;
  }

  isProbing(site: string): boolean {
    return this.stateOf(site).probing;
  }

  clearProbing(site: string): void {
    this.stateOf(site).probing = false;
  }

  markDownloaded(site: string): void {
    this.stateOf(site).remainingDownloads -= 1;
  }

  addStored(bytes: number): void {
    this._storedBytes += bytes;
  }

  addCopied(site: string, copyId?: string): void {
    const state = this.stateOf(site);
    state.counts.copied += 1;
    state.counts.waiting -= 1;
    if (state.inBatch && copyId) state.batchCopyIds.push(copyId);
  }

  addUnwanted(site: string): void {
    const state = this.stateOf(site);
    state.counts.waiting -= 1;
    if (state.inBatch && state.batchTarget > 0) state.batchTarget -= 1;
  }

  addRefused(site: string, reason: string, isSiteRefusal = false): void {
    const state = this.stateOf(site);
    state.counts.refused[reason] = (state.counts.refused[reason] ?? 0) + 1;
    if (isSiteRefusal) state.hadSiteRefusal = true;
  }

  stopSite(site: string, reason: string): void {
    const state = this.stateOf(site);
    state.counts.stopped = reason;
    state.aborted = true;
  }

  finishLane(site: string, completed: boolean): void {
    const state = this.stateOf(site);
    if (!completed) state.aborted = true;
    state.lanesLeft = Math.max(0, state.lanesLeft - 1);
  }

  finishedBatches(): FinishedBatch[] {
    const batches: FinishedBatch[] = [];
    for (const [site, state] of this.sites) {
      if (!state.inBatch || state.batchPendingRetry) continue;
      if (state.batchTarget === 0 && state.batchCopyIds.length === 0) continue;
      const done = state.hadSiteRefusal || (!state.aborted && state.lanesLeft === 0 && this.failure === undefined);
      if (!done) continue;
      batches.push({
        site,
        target: state.batchTarget,
        copyIds: state.batchCopyIds,
        refused: { ...state.counts.refused },
        hadSiteRefusal: state.hadSiteRefusal,
        storedBytes: this._storedBytes,
      });
    }
    return batches;
  }

  log(): void {
    this.sites.forEach(({ counts }, site) => console.log(JSON.stringify({ event: 'photo_copies', site, ...counts })));
  }

  private stateOf(site: string): SiteState {
    const existing = this.sites.get(site);
    if (existing) return existing;
    const state: SiteState = {
      counts: { copied: 0, waiting: 0, refused: {} },
      remainingDownloads: Number.POSITIVE_INFINITY,
      probing: false,
      inBatch: false,
      batchTarget: 0,
      batchPendingRetry: false,
      batchCopyIds: [],
      hadSiteRefusal: false,
      lanesLeft: 0,
      aborted: false,
    };
    this.sites.set(site, state);
    return state;
  }
}
