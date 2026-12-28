import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  planPass,
  type CopySite,
  type CopySnapshot,
  type PhotoFailure,
  type PhotoToCopy,
  type PlanRules,
  type StoredCopy,
} from '../src/copies/plan-pass';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const BEFORE = '2026-03-10T11:59:59.000Z';
const AFTER = '2026-03-10T12:00:01.000Z';
const TODAY = '2026-03-10';
const CHECKED_UNTIL = '2026-03-09T00:00:00.000Z';

const RULES: PlanRules = {
  dailyLimit: 3_000,
  maxTries: 3,
  newPhotoWindowMs: 48 * 60 * 60 * 1000,
  batchSize: 40,
  checkedUntil: CHECKED_UNTIL,
};

const photo = (
  site: string,
  listingId: string,
  key: string,
  position = 1,
  host = 'photos.example.test',
  extra: Partial<Pick<PhotoToCopy, 'homeId' | 'addedAt' | 'lastSeenAt'>> = {},
): PhotoToCopy => ({
  site,
  listingId,
  homeId: extra.homeId ?? listingId,
  key,
  position,
  url: `https://${host}/${key}.jpg`,
  addedAt: extra.addedAt ?? null,
  lastSeenAt: extra.lastSeenAt ?? '2026-03-01T00:00:00.000Z',
});

const copy = (site: string, key: string, state: StoredCopy['state'] = 'copied'): StoredCopy => ({
  site,
  key,
  state,
  copyId: `${site}/${key}/${state}`,
  bytes: 1,
});

const failure = (site: string, key: string, nextTryAt: string, tries = 1, reason = 'status 404'): PhotoFailure => ({
  site,
  key,
  tries,
  reason,
  nextTryAt,
});

const releasedSite = (site: string, overrides: Partial<CopySite> = {}): CopySite => ({
  site,
  day: TODAY,
  downloads: 0,
  state: 'running',
  retryAt: null,
  batchDoneAt: '2026-03-01T00:00:00.000Z',
  batchResult: 'passed',
  ...overrides,
});

const searchOf = (site: string) => `https://${site}/rentals`;
const EVERY_SITE = new Set(['one', 'two', 'three'].map(searchOf));

function planOf(
  facts: Partial<CopySnapshot>,
  permitted: Set<string> | undefined,
  rules: PlanRules = RULES,
) {
  const { photos = [] } = facts;
  const searches = facts.searches ?? photos.map(({ site, listingId }) => ({ site, listingId, search: searchOf(site) }));
  const sites = facts.sites ?? ['one', 'two', 'three'].map((site) => releasedSite(site));
  const nothing: CopySnapshot = {
    photos,
    searches,
    takenDown: [],
    copies: [],
    failures: [],
    sites,
    storedBytes: 0,
  };
  return planPass({ ...nothing, ...facts, searches, sites }, permitted, NOW, rules);
}

function plan(facts: Partial<CopySnapshot>, rules: PlanRules = RULES) {
  const { lanes, waiting } = planOf(facts, EVERY_SITE, rules);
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

  assert.deepEqual(plan({ photos, failures: [failure('one', 'failed', BEFORE)] }), {
    order: { 'photos.example.test': ['second', 'third', 'failed'] },
    waiting: { one: 3 },
  });
});

test('among failed photos the fewest tries and oldest retry go first, and 3 failures are left out', () => {
  const photos = [
    photo('one', 'a', 'twice-403', 1),
    photo('one', 'a', 'once-newer', 2),
    photo('one', 'a', 'once-older', 3),
    photo('one', 'a', 'thrice', 4),
    photo('one', 'a', 'fresh', 5),
  ];
  const failures = [
    failure('one', 'twice-403', '2026-03-09T00:00:00.000Z', 2, 'status 403'),
    failure('one', 'once-newer', '2026-03-10T11:00:00.000Z', 1),
    failure('one', 'once-older', '2026-03-10T10:00:00.000Z', 1),
    failure('one', 'thrice', '2026-03-08T00:00:00.000Z', 3),
  ];

  const result = planOf({ photos, failures }, EVERY_SITE);
  assert.deepEqual(result.lanes[0].photos.map(({ key }) => key), ['fresh', 'once-older', 'once-newer', 'twice-403']);
  assert.equal(result.sites.get('one')?.leftOut, 1);
  assert.equal(result.sites.get('one')?.waiting, 4);
});

test('photos added in the last 48 hours go first, then by position, then newest', () => {
  const photos = [
    photo('one', 'old-pos1', 'old1-older', 1, 'photos.example.test', { addedAt: '2026-03-05T00:00:00.000Z' }),
    photo('one', 'old-pos1b', 'old1-newer', 1, 'photos.example.test', { addedAt: '2026-03-06T00:00:00.000Z' }),
    photo('one', 'old-null', 'old1-null', 1, 'photos.example.test', { addedAt: null }),
    photo('one', 'new-pos2', 'new2', 2, 'photos.example.test', { addedAt: '2026-03-09T00:00:00.000Z' }),
    photo('one', 'new-pos1', 'new1', 1, 'photos.example.test', { addedAt: '2026-03-09T00:00:00.000Z' }),
  ];

  assert.deepEqual(
    plan({ photos }).order['photos.example.test'],
    ['new1', 'new2', 'old1-newer', 'old1-older', 'old1-null'],
  );
});

test('a photo that failed and a site that refused wait for their next try', () => {
  const photos = [photo('one', 'a', 'failed'), photo('one', 'a', 'due', 2), photo('two', 'b', 'refused'), photo('three', 'c', 'again')];
  const result = planOf(
    {
      photos,
      failures: [failure('one', 'failed', AFTER), failure('one', 'due', BEFORE)],
      sites: [
        releasedSite('one'),
        releasedSite('two', { state: 'waiting', retryAt: AFTER }),
        releasedSite('three', { state: 'waiting', retryAt: BEFORE }),
      ],
    },
    EVERY_SITE,
  );

  assert.deepEqual(
    {
      order: Object.fromEntries(result.lanes.map(({ host, photos: lane }) => [host, lane.map(({ key }) => key)])),
      probe: result.sites.get('three')?.probePhoto?.key,
      waiting: Object.fromEntries(result.waiting),
    },
    { order: { 'photos.example.test': ['due'] }, probe: 'again', waiting: { one: 2, two: 1, three: 1 } },
  );
});

test('a site that hits its daily limit waits until the next UTC day', () => {
  const photos = [photo('one', 'a', 'a1'), photo('two', 'b', 'b1')];
  const sites = [
    releasedSite('one', { day: TODAY, downloads: 5 }),
    releasedSite('two', { day: '2026-03-09', downloads: 5 }),
  ];
  const result = planOf({ photos, sites }, EVERY_SITE, { ...RULES, dailyLimit: 5 });

  assert.deepEqual(result.lanes[0].photos.map(({ site }) => site), ['two']);
  assert.equal(result.sites.get('one')?.held, 'daily-limit');
  assert.equal(result.sites.get('two')?.remainingDownloads, 5);
});

test('a new site gets at most 40 photos by whole homes, most recently seen first', () => {
  const home = (id: string, count: number, lastSeenAt: string) =>
    Array.from({ length: count }, (_, index) =>
      photo('one', id, `${id}-${index + 1}`, index + 1, 'photos.example.test', { lastSeenAt }),
    );
  const photos = [
    ...home('h-old', 15, '2026-03-01T00:00:00.000Z'),
    ...home('h-new', 20, '2026-03-10T00:00:00.000Z'),
    ...home('h-mid', 15, '2026-03-05T00:00:00.000Z'),
    ...home('h-tiny', 10, '2026-03-02T00:00:00.000Z'),
  ];

  const result = planOf({ photos, sites: [] }, EVERY_SITE);
  const picked = result.lanes[0].photos.map(({ homeId }) => homeId);
  assert.equal(result.sites.get('one')?.inBatch, true);
  assert.equal(result.sites.get('one')?.batchTarget, 35);
  assert.equal(new Set(picked).size, 2);
  assert.ok(picked.every((id) => id === 'h-new' || id === 'h-mid'));
});

test('a passed batch waits until PHOTO_COPIES_CHECKED_UNTIL passes it, and a failed batch always waits', () => {
  const photos = [photo('one', 'a', 'a1'), photo('two', 'b', 'b1'), photo('three', 'c', 'c1')];
  const sites = [
    releasedSite('one', { batchDoneAt: '2026-03-08T12:00:00.000Z', batchResult: 'passed' }),
    releasedSite('two', { batchDoneAt: '2026-03-09T12:00:00.000Z', batchResult: 'passed' }),
    releasedSite('three', { batchDoneAt: '2026-03-01T00:00:00.000Z', batchResult: 'failed', state: 'waiting', retryAt: BEFORE }),
  ];

  const heldResult = planOf({ photos, sites }, EVERY_SITE, { ...RULES, checkedUntil: '' });
  assert.deepEqual(heldResult.lanes, []);
  assert.equal(heldResult.sites.get('one')?.held, 'batch-wait');
  assert.equal(heldResult.sites.get('three')?.held, 'batch-failed');

  const releasedResult = planOf({ photos, sites }, EVERY_SITE, RULES);
  assert.deepEqual(releasedResult.lanes[0].photos.map(({ site }) => site), ['one']);
  assert.equal(releasedResult.sites.get('two')?.held, 'batch-wait');
  assert.equal(releasedResult.sites.get('three')?.held, 'batch-failed');
  assert.equal(releasedResult.sites.get('three')?.probing, false);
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
  const { toDelete, sitesToForget, lanes, waiting } = planOf(
    { photos, copies: [copy('one', 'kept'), copy('one', 'gone')], sites: [releasedSite('two')] },
    undefined,
  );

  assert.deepEqual(toDelete.map(({ copyId }) => copyId), ['one/gone/copied']);
  assert.deepEqual([sitesToForget, lanes, [...waiting]], [[], [], []]);
});

test('a site without permission or copies left has its row forgotten', () => {
  const photos = [photo('one', 'a', 'kept')];
  const copies = [copy('one', 'kept'), copy('two', 'gone')];
  const sites = [releasedSite('one'), releasedSite('two'), releasedSite('three')];
  const result = planOf({ photos, copies, sites }, new Set([searchOf('one')]));

  assert.deepEqual(result.sitesToForget, ['two', 'three']);
});

test('a copy that was being deleted is deleted to the end, and its photo is copied anew when it is back', () => {
  const facts = { photos: [photo('one', 'a', 'back')], copies: [copy('one', 'back', 'deleting')] };

  assert.deepEqual(deletedBy(facts), ['one/back/deleting']);
  assert.deepEqual(deletedBy(facts, undefined), ['one/back/deleting']);
  assert.deepEqual(plan(facts), { order: { 'photos.example.test': ['back'] }, waiting: { one: 1 } });
});

test('an interrupted batch counts failed photos in its target and waits when only retries remain', () => {
  const copies = [copy('one', 'c1'), copy('one', 'c2')];
  const retryOnly = planOf(
    {
      photos: [photo('one', 'a', 'c1'), photo('one', 'a', 'c2'), photo('one', 'a', 'r1'), photo('one', 'a', 'r2')],
      copies,
      failures: [failure('one', 'r1', AFTER), failure('one', 'r2', AFTER)],
      sites: [],
    },
    EVERY_SITE,
  );
  assert.equal(retryOnly.sites.get('one')?.batchPendingRetry, true);
  assert.equal(retryOnly.sites.get('one')?.batchTarget, 4);

  const mixed = planOf(
    {
      photos: [
        photo('one', 'a', 'c1'),
        photo('one', 'a', 'c2'),
        photo('one', 'a', 'r1'),
        photo('one', 'a', 'd1'),
        photo('one', 'a', 'l1'),
      ],
      copies,
      failures: [failure('one', 'r1', AFTER), failure('one', 'l1', BEFORE, 3)],
      sites: [],
    },
    EVERY_SITE,
  );
  assert.equal(mixed.sites.get('one')?.batchPendingRetry, false);
  assert.equal(mixed.sites.get('one')?.batchTarget, 5);
});

test('a resumed partial batch does not add a home that pushes it past batchSize', () => {
  const copies = [copy('one', 'done1'), copy('one', 'done2')];
  const photos = [
    photo('one', 'h-done', 'done1', 1),
    photo('one', 'h-done', 'done2', 2),
    ...Array.from({ length: 5 }, (_, i) => photo('one', 'h-big', `big-${i}`, i + 1)),
  ];
  const result = planOf({ photos, copies, sites: [] }, EVERY_SITE, { ...RULES, batchSize: 4 });
  assert.deepEqual(result.lanes, []);
});

test('a waiting site whose retry time arrived schedules a single probePhoto apart from host lanes', () => {
  const photos = [
    photo('one', 'a', 'p1', 1, 'host-a.example.test'),
    photo('one', 'b', 'p2', 1, 'host-b.example.test'),
  ];
  const result = planOf(
    { photos, sites: [releasedSite('one', { state: 'waiting', retryAt: BEFORE })] },
    EVERY_SITE,
  );
  assert.equal(result.sites.get('one')?.probing, true);
  assert.equal(result.sites.get('one')?.probePhoto?.key, 'p1');
  assert.deepEqual(
    result.lanes.map(({ host, photos: lane }) => [host, lane.map(({ key }) => key)]),
    [['host-b.example.test', ['p2']]],
  );
});
