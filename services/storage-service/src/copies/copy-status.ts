import { planPass, type CopySnapshot, type PlanRules, type SiteHold } from './plan-pass';

export interface SiteStatus {
  site: string;
  state: string;
  batch: string;
  copied: number;
  waiting: number;
  leftOut: number;
  deleting: number;
  storedBytes: number;
  downloadsToday: number;
  held?: SiteHold;
}

export function summarizeSites(
  snapshot: CopySnapshot,
  permitted: Set<string> | undefined,
  now: Date,
  rules: PlanRules,
): SiteStatus[] {
  const today = now.toISOString().slice(0, 10);
  const plan = planPass(snapshot, permitted, now, rules);
  const siteRows = new Map(snapshot.sites.map((row) => [row.site, row]));
  const names = new Set([
    ...snapshot.sites.map(({ site }) => site),
    ...snapshot.copies.map(({ site }) => site),
    ...plan.sites.keys(),
  ]);

  return [...names].sort().map((site) => {
    const row = siteRows.get(site);
    const copies = snapshot.copies.filter((copy) => copy.site === site);
    const sitePlan = plan.sites.get(site);
    return {
      site,
      state: row?.state ?? 'running',
      batch: row?.batchResult ?? 'pending',
      copied: copies.filter(({ state }) => state === 'copied').length,
      waiting: sitePlan?.waiting ?? 0,
      leftOut: sitePlan?.leftOut ?? 0,
      deleting: copies.filter(({ state }) => state === 'deleting').length,
      storedBytes: copies.reduce((total, { bytes }) => total + bytes, 0),
      downloadsToday: row?.day === today ? row.downloads : 0,
      ...(sitePlan?.held && { held: sitePlan.held }),
    };
  });
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}
