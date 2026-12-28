import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planPass, type CopySnapshot, type PhotoToCopy } from '../src/copies/plan-pass';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const BEFORE = '2026-03-10T11:59:59.000Z';
const AFTER = '2026-03-10T12:00:01.000Z';

const photo = (site: string, listingId: string, key: string, position = 1, host = 'photos.example.test'): PhotoToCopy => ({
  site,
  listingId,
  key,
  position,
  url: `https://${host}/${key}.jpg`,
});

function plan(facts: Partial<CopySnapshot>) {
  const nothing = { photos: [], takenDown: [], copied: [], failures: [], pausedSites: [], storedBytes: 0 };
  const { lanes, waiting } = planPass({ ...nothing, ...facts }, NOW);
  const order = Object.fromEntries(lanes.map(({ host, photos }) => [host, photos.map(({ key }) => key)]));
  return { order, waiting: Object.fromEntries(waiting) };
}

test('photos wait in one line per image host, the first photo of each listing first', () => {
  const photos = [
    photo('one', 'a', 'a2', 2),
    photo('one', 'a', 'a1', 1),
    photo('two', 'b', 'b1', 1),
    photo('three', 'c', 'c1', 1, 'other.example.test'),
  ];

  assert.deepEqual(plan({ photos }), {
    order: { 'photos.example.test': ['a1', 'b1', 'a2'], 'other.example.test': ['c1'] },
    waiting: { one: 2, two: 1, three: 1 },
  });
});

test('a photo in several listings of a site is copied once, and each site has its own copy', () => {
  const photos = [photo('one', 'a', 'same', 3), photo('one', 'b', 'same', 1), photo('two', 'c', 'same', 2)];

  assert.deepEqual(plan({ photos }), {
    order: { 'photos.example.test': ['same', 'same'] },
    waiting: { one: 1, two: 1 },
  });
});

test('a photo that has a copy or was taken down does not wait', () => {
  const photos = ['copied', 'removed', 'left'].map((key, index) => photo('one', 'a', key, index + 1));
  photos.push(photo('one', 'whole', 'from a removed listing'));

  assert.deepEqual(
    plan({
      photos,
      copied: [{ site: 'one', key: 'copied' }, { site: 'two', key: 'left' }],
      takenDown: [
        { site: 'one', listingId: 'a', key: 'removed' },
        { site: 'one', listingId: 'whole', key: '' },
      ],
    }),
    { order: { 'photos.example.test': ['left'] }, waiting: { one: 1 } },
  );
});

test('a photo that failed before goes after the photos that have not been tried', () => {
  const photos = [photo('one', 'a', 'failed', 1), photo('one', 'a', 'second', 2), photo('one', 'a', 'third', 3)];

  assert.deepEqual(plan({ photos, failures: [{ site: 'one', key: 'failed', nextTryAt: BEFORE }] }), {
    order: { 'photos.example.test': ['second', 'third', 'failed'] },
    waiting: { one: 3 },
  });
});

test('a photo that failed and a site that refused wait for their next try', () => {
  const photos = [photo('one', 'a', 'failed'), photo('one', 'a', 'due', 2), photo('two', 'b', 'refused'), photo('three', 'c', 'again')];

  assert.deepEqual(
    plan({
      photos,
      failures: [
        { site: 'one', key: 'failed', nextTryAt: AFTER },
        { site: 'one', key: 'due', nextTryAt: BEFORE },
      ],
      pausedSites: [
        { site: 'two', retryAt: AFTER },
        { site: 'three', retryAt: BEFORE },
      ],
    }),
    { order: { 'photos.example.test': ['again', 'due'] }, waiting: { one: 2, two: 1, three: 1 } },
  );
});
