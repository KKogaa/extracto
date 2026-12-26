export interface RunCounts {
  expected: number;
  read: number;
  failed: number;
  missing: number;
}

export interface RunSummary {
  site: string;
  startedAt: string;
  pages: RunCounts;
  listingsSaved: number;
  newHomes: number;
}

export type RunFlag =
  | { kind: 'mostly_failed'; reason: string }
  | { kind: 'few_new_homes'; median: number };

export interface RunAlert extends RunSummary {
  flags: RunFlag[];
}

export interface RunLimits {
  failedShare: number;
  newHomesShare: number;
  minEarlierRuns: number;
  minMedianNewHomes: number;
}

export interface DistrictProblem {
  reason: string | null;
  pages: number;
}

// Reasons can quote addresses and errors, so an alert only ever holds one of these fixed texts.
const SHORT_REASONS: [pattern: RegExp, reason: (match: RegExpMatchArray) => string][] = [
  [/was not accepted/, () => 'a next page was not accepted'],
  [/did not finish/, () => 'the run did not finish in time'],
  [/HTTP status (\d{3})/, ([, status]) => `the site answered with HTTP status ${status}`],
  [/timeout|timed out/i, () => 'the page timed out'],
  [/ended at page 1|is page 1 again/, () => 'a later page was page 1 again'],
  [/shows no new listings/, () => 'a page had no new listings before the end'],
  [/shows no next page/, () => 'no next page link was found'],
  [/left the (site|search)/, () => 'a page left the search'],
  [/listings with|extraction/i, () => 'the listings could not be read'],
];
const OTHER_REASON = 'another problem';

export function shortReason(reason: string | null): string {
  const text = reason ?? '';
  const known = SHORT_REASONS.find(([pattern]) => pattern.test(text));
  return known ? known[1](text.match(known[0])!) : OTHER_REASON;
}

export function judgeRun(
  summary: RunSummary,
  problems: DistrictProblem[],
  earlierNewHomes: number[],
  limits: RunLimits,
): RunFlag[] {
  return [...mostlyFailed(summary.pages, problems, limits), ...fewNewHomes(summary.newHomes, earlierNewHomes, limits)];
}

function mostlyFailed({ expected, failed, missing }: RunCounts, problems: DistrictProblem[], limits: RunLimits): RunFlag[] {
  if (expected === 0 || (failed + missing) / expected < limits.failedShare) return [];
  return [{ kind: 'mostly_failed', reason: mostCommonReason(problems) }];
}

function fewNewHomes(newHomes: number, earlier: number[], limits: RunLimits): RunFlag[] {
  if (earlier.length < limits.minEarlierRuns) return [];
  const median = medianOf(earlier);
  if (median < limits.minMedianNewHomes || newHomes >= median * limits.newHomesShare) return [];
  return [{ kind: 'few_new_homes', median }];
}

function mostCommonReason(problems: DistrictProblem[]): string {
  const pagesByReason = new Map<string, number>();
  problems.forEach(({ reason, pages }) => {
    const short = shortReason(reason);
    pagesByReason.set(short, (pagesByReason.get(short) ?? 0) + pages);
  });
  const [mostCommon] = [...pagesByReason].sort(([, a], [, b]) => b - a);
  return mostCommon?.[0] ?? OTHER_REASON;
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
