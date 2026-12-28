interface SiteCounts {
  copied: number;
  waiting: number;
  refused: Record<string, number>;
  stopped?: string;
}

export class CopyRound {
  failure?: unknown;
  private readonly sites: Map<string, SiteCounts>;

  constructor(
    waiting: Map<string, number>,
    private storedBytes: number,
    private readonly maxStoredBytes: number,
    private readonly endsAt: number,
  ) {
    this.sites = new Map([...waiting].map(([site, count]) => [site, { copied: 0, waiting: count, refused: {} }]));
  }

  get isFull(): boolean {
    return this.storedBytes >= this.maxStoredBytes;
  }

  canCopy(site: string, now: Date): boolean {
    const isOver = this.failure !== undefined || this.isFull || now.getTime() >= this.endsAt;
    return !isOver && this.countsOf(site).stopped === undefined;
  }

  addStored(bytes: number): void {
    this.storedBytes += bytes;
  }

  addCopied(site: string): void {
    const counts = this.countsOf(site);
    counts.copied += 1;
    counts.waiting -= 1;
  }

  addUnwanted(site: string): void {
    this.countsOf(site).waiting -= 1;
  }

  addRefused(site: string, reason: string): void {
    const { refused } = this.countsOf(site);
    refused[reason] = (refused[reason] ?? 0) + 1;
  }

  stopSite(site: string, reason: string): void {
    this.countsOf(site).stopped = reason;
  }

  log(): void {
    this.sites.forEach((counts, site) => console.log(JSON.stringify({ event: 'photo_copies', site, ...counts })));
  }

  private countsOf(site: string): SiteCounts {
    const counts = this.sites.get(site) ?? { copied: 0, waiting: 0, refused: {} };
    this.sites.set(site, counts);
    return counts;
  }
}
