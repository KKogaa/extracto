import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { ListingPhotosService, type GalleryPage } from '../src/services/listing-photos.service';
import type { PagePhotoCounts } from '../src/services/photo-counts';
import type { ListingPhotos } from '../src/types/listing-photos.types';

const SITE = 'one.example.test';
const SEARCH = `https://${SITE}/rentals`;
const HOST = 'photos.example.com';
const RECORD = {
  source: SITE,
  collect: ['/rentals'],
  startDate: '2026-03-01',
  endDate: '2026-12-31',
  photos: true,
};
const COLLECTION = { search: SEARCH, startedAt: '2026-03-10T00:00:00.000Z', page: 1, pages: 1 };
const photo = (name: string, host = HOST) => ({ sizes: [{ url: `https://${host}/${name}.jpg` }] });

function pageOf(facts: Partial<GalleryPage> = {}): GalleryPage {
  return {
    jobId: 'job',
    site: SITE,
    fetchedAt: new Date('2026-03-10T12:00:00.000Z'),
    collection: COLLECTION,
    galleries: [
      { listing: [SITE, 'a', 'rent'], images: [photo('one'), photo('two'), photo('other', 'ads.example.net')] },
      { listing: [SITE, 'b', 'rent'], images: [] },
    ],
    ...facts,
  };
}

function setUp(t: TestContext, record: object, today = '2026-03-11', hosts: Record<string, string[]> = { [SITE]: [HOST] }) {
  const log = t.mock.method(console, 'log', () => {});
  const folder = mkdtempSync(join(tmpdir(), 'listing-photos-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'permissions.json');
  writeFileSync(path, JSON.stringify([record]));

  const saved: ListingPhotos[][] = [];
  const counts: PagePhotoCounts[] = [];
  const service = new ListingPhotosService(
    {
      save: async (photosOfPage, _observedAt, isAllowed) => {
        const allowed = isAllowed();
        if (allowed) saved.push(photosOfPage);
        return allowed;
      },
    },
    {
      recordPhotoCounts: async (_collection, pageCounts) => {
        counts.push(pageCounts);
      },
    },
    { hosts, maxPerListing: 50, maxUrlLength: 2048 },
    path,
    () => new Date(`${today}T12:00:00.000Z`),
  );
  const lines = () => log.mock.calls.map(({ arguments: [line] }) => String(line));
  return { service, saved, counts, lines };
}

test('the photos of an allowed site are saved, and the log counts them without an address', async (t) => {
  const { service, saved, counts, lines } = setUp(t, RECORD);

  await service.saveFetched(pageOf());

  assert.deepEqual(
    saved.map((page) => page.map(({ listing, photos }) => [listing, photos.map(({ url }) => url)])),
    [[[[SITE, 'a', 'rent'], [`https://${HOST}/one.jpg`, `https://${HOST}/two.jpg`]], [[SITE, 'b', 'rent'], []]]],
  );
  const facts = {
    allowed: true,
    listings: 2,
    listingsWithPhotos: 1,
    kept: 2,
    dropped: [{ reason: 'host not expected', count: 1 }],
  };
  assert.deepEqual(counts, [facts]);
  assert.deepEqual(lines().map((line) => JSON.parse(line)), [{ event: 'listing_photos', jobId: 'job', ...facts }]);
  assert.ok(!lines().some((line) => line.includes('http')));
});

const refusals = [
  { name: 'the site has no photo permission', record: { ...RECORD, photos: false } },
  { name: 'the page was fetched before the permission started', record: { ...RECORD, startDate: '2026-03-11' } },
  { name: 'the permission ended before today', record: { ...RECORD, endDate: '2026-03-10' } },
  { name: 'the permission is for another search', record: { ...RECORD, collect: ['/rooms'] } },
];

for (const { name, record } of refusals) {
  test(`nothing is saved when ${name}`, async (t) => {
    const { service, saved, counts, lines } = setUp(t, record);

    await service.saveFetched(pageOf());
    await service.saveReprocessed(pageOf());

    assert.deepEqual(saved, []);
    assert.deepEqual(counts, [{ allowed: false }]);
    const line = { event: 'listing_photos', jobId: 'job', allowed: false };
    assert.deepEqual(lines().map((each) => JSON.parse(each)), [line, line]);
    assert.ok(!lines().some((each) => each.includes('http')));
  });
}

test('a page that gives no photo says so', async (t) => {
  const { service, lines } = setUp(t, RECORD);

  await service.saveFetched(pageOf({ galleries: [{ listing: [SITE, 'a', 'rent'], images: [] }] }));

  const [{ listingsWithPhotos, note }] = lines().map((line) => JSON.parse(line));
  assert.deepEqual([listingsWithPhotos, note], [0, 'the page gave no photos']);
});

test('no photo passes for a site without expected hosts', async (t) => {
  const { service, saved, counts } = setUp(t, RECORD, '2026-03-11', {});

  await service.saveFetched(pageOf());

  assert.ok(saved.flat().every(({ photos }) => photos.length === 0));
  assert.deepEqual(counts.map((page) => page.allowed && page.dropped), [[{ reason: 'host not expected', count: 3 }]]);
});

test('a reprocessed page is saved but does not count for the run', async (t) => {
  const { service, saved, counts } = setUp(t, RECORD);

  await service.saveReprocessed(pageOf());

  assert.equal(saved.length, 1);
  assert.deepEqual(counts, []);
});
