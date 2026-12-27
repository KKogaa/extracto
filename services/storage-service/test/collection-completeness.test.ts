import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countPages,
  endsRun,
  firstPageAgain,
  whyIncomplete,
  type PageRecord,
} from '../src/services/collection-completeness';
import { hasConfirmedNextLinks } from '../src/services/next-page';
import type { ListingKey } from '../src/types/real-estate.types';

const listing = (id: number): ListingKey => ['one.example.test', String(id), 'rent'];
const page = (number: number, facts: Partial<PageRecord> = {}): PageRecord => ({
  page: number,
  problem: null,
  listings: [listing(number)],
  hasNextPage: true,
  ...facts,
});
const pagesTo = (last: number) => Array.from({ length: last }, (_, index) => page(index + 1));
const search = (last: number) => [...pagesTo(last - 1), page(last, { hasNextPage: false })];
const empty = (number: number) => page(number, { listings: [], hasNextPage: false });
const failed = (number: number, problem = 'Request failed') => page(number, { problem, listings: [], hasNextPage: false });

test('a search read past its last page is complete', () => {
  assert.equal(whyIncomplete([...search(9), empty(10)], false), null);
  assert.equal(whyIncomplete([page(0), page(1, { hasNextPage: false }), empty(2)], false), null);
});

test('empty or repeated pages after the last one keep it complete', () => {
  const after = (facts: Partial<PageRecord>) =>
    Array.from({ length: 27 }, (_, index) => page(24 + index, { hasNextPage: false, ...facts }));

  assert.equal(whyIncomplete([...search(23), ...after({ listings: [] })], false), null);
  assert.equal(whyIncomplete([...search(23), ...after({ listings: [listing(23)] })], false), null);
  assert.equal(whyIncomplete([...search(23), ...after({ listings: [listing(1)], hasNextPage: true })], false), null);
});

test('an advert that moved to the next page during the run changes nothing', () => {
  const moved = [page(1), page(2, { listings: [listing(1), listing(2)] }), page(3, { hasNextPage: false }), empty(4)];

  assert.equal(whyIncomplete(moved, false), null);
});

const doubtful: Record<string, [pages: PageRecord[], reason: string]> = {
  'a page failed': [
    [page(1), page(2, { problem: 'HTTP status 403' }), page(3, { hasNextPage: false })],
    'page 2: HTTP status 403',
  ],
  'the run starts after the first page': [[page(2), page(3, { hasNextPage: false })], 'starts at page 2'],
  'the search has more pages than the run': [pagesTo(3), 'page 3 links to a next page'],
  'the run ends on the last page it could read': [search(10), 'the run stops at page 10, so the search may have more'],
  'the capped run ends on a page that does not exist': [[...pagesTo(9), empty(10)], 'page 10 shows no new listings'],
  'the only page shows no next one': [search(1), 'the run stops at page 1, so the search may have more'],
  'the only page links to a next one': [[page(1)], 'page 1 links to a next page'],
  'no next link is recognised': [
    pagesTo(3).map((read) => ({ ...read, hasNextPage: false })),
    'page 1 shows no next page',
  ],
  'a block page answers in the middle': [
    [page(1), page(2, { listings: [], hasNextPage: false }), page(3), page(4, { hasNextPage: false })],
    'page 2 shows no new listings',
  ],
  'every page answers with page 1': [
    [...pagesTo(3).map((read) => ({ ...read, listings: [listing(1)] })), page(4, { listings: [listing(1)], hasNextPage: false }), empty(5)],
    'page 2 shows no new listings',
  ],
  'a page after the last one has new listings': [
    [page(1), page(2, { hasNextPage: false }), page(3)],
    'page 3 shows new listings after the last page, 2',
  ],
  'page 2 links to a next page and page 3 is empty': [
    [page(1), page(2), empty(3)],
    'page 3 shows no new listings',
  ],
  'page 1 links to a next page and page 2 ended at page 1': [
    [page(1), page(2, { problem: firstPageAgain(2), listings: [listing(1)], hasNextPage: false })],
    'page 2: page 2 ended at page 1',
  ],
  'page 1 links to a next page and page 2 repeats it': [
    [page(1), page(2, { listings: [listing(1)], hasNextPage: false })],
    'page 2 shows no new listings',
  ],
};

for (const [name, [pages, reason]] of Object.entries(doubtful)) {
  test(`incomplete: ${name}`, () => assert.equal(whyIncomplete(pages, false), reason));
}

test('one-page district with an empty second page is complete on any site', () => {
  const onePage = [page(1, { hasNextPage: false }), empty(2)];
  assert.equal(whyIncomplete(onePage, false), null);
  assert.equal(whyIncomplete(onePage, true), null);
  assert.equal(whyIncomplete([page(0, { hasNextPage: false }), empty(1)], false), null);
});

test('one-page district whose second page repeats page 1 is complete only on confirmed sites', () => {
  const repeatedByBody = [page(1, { hasNextPage: false }), page(2, { listings: [listing(1)], hasNextPage: false })];
  const repeatedByUrl = [
    page(1, { hasNextPage: false }),
    page(2, { problem: firstPageAgain(2), listings: [listing(1)], hasNextPage: false }),
  ];

  assert.equal(whyIncomplete(repeatedByBody, true), null);
  assert.equal(whyIncomplete(repeatedByUrl, true), null);
  assert.equal(
    whyIncomplete(repeatedByBody, false),
    'page 2 is page 1 again, and the next links of this site are not confirmed',
  );
  assert.equal(
    whyIncomplete(repeatedByUrl, false),
    'page 2 is page 1 again, and the next links of this site are not confirmed',
  );
});

test('one-page district whose second page failed is incomplete', () => {
  assert.equal(whyIncomplete([page(1, { hasNextPage: false }), failed(2, 'HTTP status 403')], true), 'page 2: HTTP status 403');
  assert.equal(
    whyIncomplete([page(1, { hasNextPage: false }), page(2, { listings: [listing(1)], hasNextPage: true })], true),
    'page 1 shows no next page',
  );
});

test('endsRun stops on empty, repeated, page 1 again, refusal, or two failures in a row', () => {
  assert.equal(endsRun([page(1)], false, 2), false);
  assert.equal(endsRun([page(1), page(2)], false, 2), false);
  assert.equal(endsRun([page(1), empty(2)], false, 2), true);
  assert.equal(endsRun([page(1), page(2, { listings: [listing(1)] })], false, 2), true);
  assert.equal(endsRun([page(1), page(2, { problem: firstPageAgain(2) })], false, 2), true);
  assert.equal(endsRun([page(1)], true, 2), true);
  assert.equal(endsRun([failed(1)], false, 2), false);
  assert.equal(endsRun([page(1), failed(2)], false, 2), false);
  assert.equal(endsRun([page(1), failed(2), failed(3)], false, 2), true);
  assert.equal(endsRun([page(1), failed(2), empty(3)], false, 2), true);
  assert.equal(endsRun([page(1), failed(2), page(3)], false, 2), false);
});

test('countPages counts expected, failed, and missing pages', () => {
  assert.deepEqual(countPages([...search(3), empty(4)]), { expected: 4, failed: 0, missing: 0 });
  assert.deepEqual(countPages([page(1), failed(2), empty(3)]), { expected: 3, failed: 1, missing: 0 });
  assert.deepEqual(countPages([page(1), page(2)], 1), { expected: 3, failed: 0, missing: 1 });
  assert.deepEqual(
    countPages([page(1, { hasNextPage: false }), page(2, { problem: firstPageAgain(2), listings: [listing(1)], hasNextPage: false })]),
    { expected: 2, failed: 0, missing: 0 },
  );
  assert.deepEqual(
    countPages([page(1), page(2, { problem: firstPageAgain(2), listings: [listing(1)], hasNextPage: false })]),
    { expected: 2, failed: 1, missing: 0 },
  );
});

test('countPages counts a page that should have had listings as failed', () => {
  const noListings = { listings: [], hasNextPage: false };

  assert.equal(countPages([page(1, noListings)]).failed, 1);
  assert.equal(countPages([page(1), page(2, noListings)]).failed, 1);
  assert.equal(countPages([page(1), page(2, { listings: [listing(1)], hasNextPage: false })]).failed, 1);
});

test('countPages does not count page 1 again after the last page of a longer search', () => {
  const again = page(4, { problem: firstPageAgain(4), listings: [listing(1)], hasNextPage: false });

  assert.equal(countPages([...search(3), again]).failed, 0);
});

test('hasConfirmedNextLinks recognises configured hosts and their subdomains only', () => {
  const confirmed = ['urbania.pe'];
  assert.equal(hasConfirmedNextLinks('https://urbania.pe/buscar/alquiler', confirmed), true);
  assert.equal(hasConfirmedNextLinks('https://www.urbania.pe/buscar/alquiler', confirmed), true);
  assert.equal(hasConfirmedNextLinks('https://adondevivir.com/buscar/alquiler', confirmed), false);
  assert.equal(hasConfirmedNextLinks('https://noturbania.pe/buscar/alquiler', confirmed), false);
  assert.equal(hasConfirmedNextLinks('not a url', confirmed), false);
});
