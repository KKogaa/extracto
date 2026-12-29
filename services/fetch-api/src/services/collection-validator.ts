export function collectionErrors(collection: unknown, jobUrl: string): string[] {
  if (typeof collection !== 'object' || collection === null) return ['collection must be an object'];

  const { search, startedAt, page, pages, pageParam } = collection as Record<string, unknown>;
  const checks: [passes: boolean, error: string][] = [
    [isOnHostOf(search, jobUrl), 'search must be a URL on the same host as url'],
    [isPastIsoTime(startedAt), 'startedAt must be an ISO 8601 UTC time with milliseconds that is not in the future'],
    [isIntegerFrom(0, page), 'page must be an integer of 0 or more'],
    [isIntegerFrom(1, pages), 'pages must be an integer of 1 or more'],
    [pageParam === undefined || (typeof pageParam === 'string' && pageParam !== ''), 'pageParam must be a non-empty string'],
  ];
  return checks.filter(([passes]) => !passes).map(([, error]) => error);
}

export function nextPagesErrors(nextPages: unknown, collection: unknown): string[] {
  if (nextPages === undefined) return [];
  if (!Array.isArray(nextPages)) return ['nextPages must be an array'];
  if (collection === undefined) return ['nextPages requires collection'];
  return [];
}

function isOnHostOf(search: unknown, jobUrl: string): boolean {
  return typeof search === 'string' && URL.canParse(search) && new URL(search).hostname === new URL(jobUrl).hostname;
}

export function isPastIsoTime(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value && time.getTime() <= Date.now();
}

function isIntegerFrom(minimum: number, value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= minimum;
}
