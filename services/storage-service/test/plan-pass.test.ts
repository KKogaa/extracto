import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planPass, type CopySnapshot, type PhotoToCopy, type StoredCopy } from '../src/copies/plan-pass';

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

const copy = (site: string, key: string, state: StoredCopy['state'] = 'copied'): StoredCopy => ({
  site,
  key,
  state,
  copyId: `${site}/${key}/${state}`,
  bytes: 1,
});

const searchOf = (site: string) => `https://${site}/rentals`;
const EVERY_SITE = new Set(['one', 'two', 'three'].map(searchOf));

function planOf(facts: Partial<CopySnapshot>, permitted: Set<string> | undefined) {
  const { photos = [] } = facts;
  const searches = photos.map(({ site, listingId }) => ({ site, listingId, search: searchOf(site) }));
  const nothing = { photos, searches, takenDown: [], copies: [], failures: [], pausedSites: [], storedBytes: 0 };
  return planPass({ ...nothing, ...facts }, permitted, NOW);
}

function plan(facts: Partial<CopySnapshot>) {
  const { lanes, waiting } = planOf(facts, EVERY_SITE);
  const order = Object.fromEntries(lanes.map(({ host, photos }) => [host, photos.map(({ key }) => key)]));
  return { order, waiting: Object.fromEntries(waiting) };
}

function deletedBy(facts: Partial<CopySnapshot>, permitted: Set<string> | undefined = EVERY_SITE) {
  return planOf(facts, permitted).toDelete.map(({ copyId }) => copyId);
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
      copies: [copy('one', 'copied'), copy('two', 'left')],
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

test('a copy is deleted when no active listing has its photo any more, and kept while one has', () => {
  const photos = [photo('one', 'a', 'kept'), photo('one', 'b', 'shared')];
  const copies = [copy('one', 'kept'), copy('one', 'shared'), copy('one', 'gone'), copy('two', 'kept')];

  assert.deepEqual(deletedBy({ photos, copies }), ['one/gone/copied', 'two/kept/copied']);
});

test('a copy is deleted when its photo or listing was taken down, and stays for a home that still shows it', () => {
  const photos = [photo('one', 'a', 'removed'), photo('one', 'b', 'whole'), photo('one', 'b', 'shared'), photo('one', 'c', 'shared')];
  const takenDown = [
    { site: 'one', listingId: 'a', key: 'removed' },
    { site: 'one', listingId: 'b', key: '' },
  ];
  const copies = [copy('one', 'removed'), copy('one', 'whole'), copy('one', 'shared')];

  assert.deepEqual(deletedBy({ photos, takenDown, copies }), ['one/removed/copied', 'one/whole/copied']);
});

test('a copy is deleted when no search of its listings permits copies, and kept while one does', () => {
  const photos = [photo('one', 'a', 'ended'), photo('one', 'b', 'open')];
  const searches = [
    { site: 'one', listingId: 'a', search: 'https://one/ended' },
    { site: 'one', listingId: 'b', search: 'https://one/ended' },
    { site: 'one', listingId: 'b', search: 'https://one/open' },
  ];
  const copies = [copy('one', 'ended'), copy('one', 'open')];

  assert.deepEqual(deletedBy({ photos, searches, copies }, new Set(['https://one/open'])), ['one/ended/copied']);
  assert.deepEqual(deletedBy({ photos, searches, copies }, new Set()), ['one/ended/copied', 'one/open/copied']);
});

test('without a usable permission file nothing is copied, and only what left its listings is deleted', () => {
  const photos = [photo('one', 'a', 'kept'), photo('one', 'a', 'new', 2)];
  const { toDelete, lanes, waiting } = planOf({ photos, copies: [copy('one', 'kept'), copy('one', 'gone')] }, undefined);

  assert.deepEqual(toDelete.map(({ copyId }) => copyId), ['one/gone/copied']);
  assert.deepEqual([lanes, [...waiting]], [[], []]);
});

test('a copy that was being deleted is deleted to the end, and its photo is copied anew when it is back', () => {
  const facts = { photos: [photo('one', 'a', 'back')], copies: [copy('one', 'back', 'deleting')] };

  assert.deepEqual(deletedBy(facts), ['one/back/deleting']);
  assert.deepEqual(deletedBy(facts, undefined), ['one/back/deleting']);
  assert.deepEqual(plan(facts), { order: { 'photos.example.test': ['back'] }, waiting: { one: 1 } });
});
