import { isPastIsoTime } from './collection-validator';

const MAX_ADVERT_ID_LENGTH = 200;

export function advertErrors(advert: unknown, collection: unknown, nextPages: unknown): string[] {
  if (advert === undefined) return [];
  if (typeof advert !== 'object' || advert === null || Array.isArray(advert)) {
    return ['advert must be an object'];
  }

  const { id, requestedAt } = advert as Record<string, unknown>;
  const checks: [passes: boolean, error: string][] = [
    [
      typeof id === 'string' && id.trim().length >= 1 && id.length <= MAX_ADVERT_ID_LENGTH,
      'id must be a string of 1 to 200 characters',
    ],
    [
      isPastIsoTime(requestedAt),
      'requestedAt must be an ISO 8601 UTC time with milliseconds that is not in the future',
    ],
    [collection === undefined, 'advert cannot be combined with collection'],
    [nextPages === undefined, 'advert cannot be combined with nextPages'],
  ];
  return checks.filter(([passes]) => !passes).map(([, error]) => error);
}
