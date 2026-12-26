import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sumPhotoCounts } from '../src/services/photo-counts';

const NOTHING = { listings: 0, listingsWithPhotos: 0, photosKept: 0, dropped: {} };

test('the counts of the pages are added up and their reasons merged', () => {
  const page = { allowed: true as const, listings: 30, listingsWithPhotos: 20, kept: 90 };

  const total = sumPhotoCounts([
    { ...page, dropped: [{ reason: 'not https', count: 2 }, { reason: 'over 50', count: 1 }] },
    { ...page, dropped: [{ reason: 'not https', count: 3 }] },
    { allowed: false },
  ]);

  assert.deepEqual(total, {
    allowed: true,
    listings: 60,
    listingsWithPhotos: 40,
    photosKept: 180,
    dropped: { 'not https': 5, 'over 50': 1 },
  });
});

test('a run without an allowed page says so, and a run without counts says nothing about it', () => {
  assert.deepEqual(sumPhotoCounts([{ allowed: false }]), { allowed: false, ...NOTHING });
  assert.deepEqual(sumPhotoCounts([]), { allowed: null, ...NOTHING });
});
