import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { whyIncomplete } from '../src/services/collection-completeness';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import type { PageReading, RunDecisionInput } from '../src/turso/collection-store';
import type { GalleryPage } from '../src/services/listing-photos.service';
import type { CollectionPage, FetchResult, PageRequest } from '../src/types';
import type { Product } from '../src/types/product.types';
import type { RealEstateProject } from '../src/types/project.types';
import type { RealEstateListing } from '../src/types/real-estate.types';

const SEARCH = 'https://urbania.pe/buscar/alquiler-de-departamentos-en-valle-inventado--ciudad-ficticia--ciudad-ficticia';
const CATEGORY = 'https://www.falabella.com.pe/falabella-pe/category/cat000001/Inventada';
const FETCHED_AT = '2026-01-02T03:04:05.000Z';
const CARDS = readFileSync(join(__dirname, 'fixtures', 'property-search-cards.html'), 'utf-8');

const COLLECTION: CollectionPage = { search: SEARCH, startedAt: '2026-01-02T03:00:00.000Z', page: 1, pages: 2, pageParam: 'page' };
const CARD_KEYS = [['urbania.pe', '900000001', 'rent'], ['urbania.pe', '900000002', 'rent']];

const kettle = {
  productId: '900001',
  displayName: 'Invented kettle',
  url: 'https://www.falabella.com.pe/falabella-pe/product/900001/invented-kettle',
  prices: [{ type: 'internetPrice', price: ['99.90'], symbol: 'S/ ', crossed: false }],
};

function setUp(
  t: TestContext,
  storeError?: Error,
  options: {
    recordPageResult?: boolean;
    requestResult?: string | null;
    requestError?: Error;
    photoError?: Error;
  } = {},
) {
  const log = t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const products: { ids: string[]; observedAt: string }[] = [];
  const correctedProducts: { ids: string[]; observedAt: string }[] = [];
  const listings: { ids: string[]; observedAt: string }[] = [];
  const correctedListings: { ids: string[]; observedAt: string }[] = [];
  const projects: { ids: string[]; observedAt: string; search: string | null }[] = [];
  const pages: { collection: CollectionPage; reading: PageReading; observedAt: Date; run: RunDecisionInput }[] = [];
  const unaccepted: { collection: CollectionPage; reason: string }[] = [];
  const requested: PageRequest[][] = [];
  const photoPages: { kind: 'fetched' | 'reprocessed'; page: GalleryPage }[] = [];
  const projectPhotoPages: typeof photoPages = [];
  const keepIn = (kept: typeof photoPages) => (kind: 'fetched' | 'reprocessed') => async (page: GalleryPage) => {
    if (options.photoError) throw options.photoError;
    kept.push({ kind, page });
  };
  const keepPhotos = keepIn(photoPages);
  const keepProjectPhotos = keepIn(projectPhotoPages);
  const outcomes = new JobOutcomeService(
    {
      saveProducts: async (saved: Product[], observedAt) => {
        if (storeError) throw storeError;
        products.push({ ids: saved.map(({ productId }) => productId), observedAt: observedAt.toISOString() });
        return saved.length;
      },
      correctProducts: async (saved: Product[], observedAt) => {
        if (storeError) throw storeError;
        correctedProducts.push({ ids: saved.map(({ productId }) => productId), observedAt: observedAt.toISOString() });
        return saved.length;
      },
    },
    {
      saveListings: async (saved: RealEstateListing[], observedAt) => {
        if (storeError) throw storeError;
        listings.push({ ids: saved.map(({ listingId }) => listingId), observedAt: observedAt.toISOString() });
        return saved.length;
      },
      correctListings: async (saved: RealEstateListing[], observedAt) => {
        if (storeError) throw storeError;
        correctedListings.push({ ids: saved.map(({ listingId }) => listingId), observedAt: observedAt.toISOString() });
        return saved.length;
      },
    },
    {
      recordPage: async (collection, reading, observedAt, run) => {
        pages.push({ collection, reading, observedAt, run });
        return options.recordPageResult ?? false;
      },
      closeUnaccepted: async (collection, reason) => {
        unaccepted.push({ collection, reason });
      },
    },
    {
      request: async (nextPages) => {
        requested.push(nextPages);
        if (options.requestError) throw options.requestError;
        return options.requestResult ?? null;
      },
    },
    { saveFetched: keepPhotos('fetched'), saveReprocessed: keepPhotos('reprocessed') },
    {
      saveProjects: async (saved: RealEstateProject[], observedAt, search) => {
        if (storeError) throw storeError;
        projects.push({ ids: saved.map(({ projectId }) => projectId), observedAt: observedAt.toISOString(), search });
        return saved.length;
      },
    },
    { saveFetched: keepProjectPhotos('fetched'), saveReprocessed: keepProjectPhotos('reprocessed') },
  );
  const fetched = (
    url: string,
    html: string,
    extractedData?: FetchResult['extractedData'],
    collection?: CollectionPage,
    nextPages?: PageRequest[],
  ) => {
    const result = { jobId: 'job', url, html, extractedData, statusCode: 200, fetchedAt: FETCHED_AT };
    return outcomes.recordFetched(result as unknown as FetchResult, collection, nextPages);
  };
  const lines = () => log.mock.calls.map(({ arguments: [line] }) => String(line));
  const logged = () => lines().filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));

  return {
    outcomes,
    fetched,
    products,
    correctedProducts,
    listings,
    correctedListings,
    projects,
    pages,
    unaccepted,
    requested,
    photoPages,
    projectPhotoPages,
    errors,
    lines,
    logged,
  };
}

const outcomeOf = (url: string, facts: object) => ({
  event: 'job_outcome',
  jobId: 'job',
  url,
  state: 'completed',
  reason: null,
  statusCode: 200,
  saved: 0,
  rejections: [],
  ...facts,
});

test('a failed collection is logged with its reason and status code, and stores nothing', async (t) => {
  const { outcomes, products, listings, logged } = setUp(t);

  await outcomes.recordFailure({ jobId: 'job', url: SEARCH }, 'The site answered with HTTP status 403', 403);
  await outcomes.recordFailure({ jobId: 'job', url: SEARCH }, 'Failed to load page');

  assert.deepEqual(logged(), [
    outcomeOf(SEARCH, { state: 'failed', reason: 'The site answered with HTTP status 403', statusCode: 403 }),
    outcomeOf(SEARCH, { state: 'failed', reason: 'Failed to load page', statusCode: null }),
  ]);
  assert.deepEqual([products, listings], [[], []]);
});

test('only the accepted listings are stored, with the time the page was collected', async (t) => {
  const { fetched, products, listings, logged } = setUp(t);
  const broken = '<div data-to-posting=""></div><div data-to-posting="/inmueble/invented"></div>';
  const unread = '<div data-id="900000004" data-to-posting="/inmueble/invented-900000004"></div>';

  await fetched(SEARCH, CARDS + broken + unread);

  assert.deepEqual(listings, [{ ids: ['900000001', '900000002'], observedAt: FETCHED_AT }]);
  assert.deepEqual(products, []);
  assert.deepEqual(logged(), [
    outcomeOf(SEARCH, {
      saved: 2,
      rejections: [
        { reason: 'no stable id', count: 2 },
        { reason: 'no price, area or bedrooms', count: 1 },
      ],
    }),
  ]);
});

test('only the accepted Falabella products are stored, with the time the page was collected', async (t) => {
  const { fetched, products, listings, logged } = setUp(t);
  const unpriced = { ...kettle, productId: '900002', prices: [] };

  await fetched(CATEGORY, '', { productData: JSON.stringify([kettle, kettle, unpriced]) });

  assert.deepEqual(products, [{ ids: ['900001'], observedAt: FETCHED_AT }]);
  assert.deepEqual(listings, []);
  assert.deepEqual(logged(), [
    outcomeOf(CATEGORY, { saved: 1, rejections: [{ reason: 'no price above 0', count: 1 }] }),
  ]);
});

test('a page with no usable record needs review and stores nothing', async (t) => {
  const { fetched, products, listings, logged } = setUp(t);

  await fetched(SEARCH, '<p>nothing here</p>');
  await fetched(SEARCH, '<div data-to-posting="/inmueble/invented"></div>');
  await fetched(CATEGORY, '<p>nothing here</p>');
  await fetched('https://shop.example.test/list', '', { data: [] });

  assert.deepEqual(logged().map(({ state }) => state), Array(4).fill('needs_review'));
  assert.deepEqual(logged().slice(1).map(({ reason }) => reason), [
    'No listings extracted: every listing was rejected (1 with no stable id)',
    'No listings extracted: the job saved no data',
    'No listings extracted: no products in the saved data',
  ]);
  assert.deepEqual([products, listings], [[], []]);
});

test('a job that was not meant to save data is completed, and the log says it saved none', async (t) => {
  const { fetched, logged } = setUp(t);
  const url = 'https://shop.example.test/about';

  await fetched(url, '<p>no listings expected</p>');

  assert.deepEqual(logged(), [outcomeOf(url, { reason: 'the job saved no data' })]);
});

test('a failed extraction is logged as one and does not reach the caller', async (t) => {
  const { fetched, products, logged } = setUp(t);
  const broken = new Proxy({}, { ownKeys: () => { throw new Error('invented reader crash'); } });

  await fetched(CATEGORY, '', broken);

  assert.deepEqual(logged(), [
    outcomeOf(CATEGORY, { state: 'failed', reason: 'Step extraction failed: invented reader crash' }),
  ]);
  assert.deepEqual(products, []);
});

test('the caller gets the state, the reason and the parser version of a page', async (t) => {
  const { fetched } = setUp(t);

  assert.deepEqual(await fetched(SEARCH, CARDS), { state: 'completed', reason: null, parserVersion: 8 });
  assert.deepEqual(await fetched(CATEGORY, '', { data: [kettle] }), { state: 'completed', reason: null, parserVersion: 1 });
  assert.deepEqual(await fetched('https://shop.example.test/list', '', { data: [] }), {
    state: 'needs_review',
    reason: 'No listings extracted: no products in the saved data',
    parserVersion: null,
  });
});

test('a failed store reaches the caller and is not logged as a failed extraction', async (t) => {
  const storeError = new Error('invented database outage');
  const { fetched, errors, logged } = setUp(t, storeError);

  await assert.rejects(fetched(SEARCH, CARDS), storeError);
  await assert.rejects(fetched(CATEGORY, '', { data: [kettle] }), storeError);

  const failure = { state: 'failed', reason: 'Step storage failed: invented database outage' };
  assert.deepEqual(logged(), [outcomeOf(SEARCH, failure), outcomeOf(CATEGORY, failure)]);
  assert.equal(errors.mock.callCount(), 0);
});

test('saved data that is not valid JSON is not quoted in the log', async (t) => {
  const { fetched, lines } = setUp(t);

  await fetched(CATEGORY, '', { productData: 'Invented page' });

  assert.doesNotMatch(lines().join('\n'), /Invented/);
});

test('a page of a collection is recorded with its listings, the unread ones and its next page', async (t) => {
  const { fetched, pages } = setUp(t);
  const unread = '<div data-id="900000004" data-to-posting="/inmueble/invented-900000004"></div><a href="?page=2">2</a>';

  await fetched(SEARCH, CARDS + unread, undefined, COLLECTION);
  await fetched(SEARCH, '<p>nothing here</p>', undefined, COLLECTION);

  const unreadKey = ['urbania.pe', '900000004', 'rent'];
  assert.deepEqual(pages, [
    {
      collection: COLLECTION,
      reading: { problem: null, listings: [...CARD_KEYS, unreadKey], unread: [unreadKey], hasNextPage: true },
      observedAt: new Date(FETCHED_AT),
      run: { hasNextPages: false, isRefused: false },
    },
    {
      collection: COLLECTION,
      reading: { problem: null, listings: [], unread: [], hasNextPage: false },
      observedAt: new Date(FETCHED_AT),
      run: { hasNextPages: false, isRefused: false },
    },
  ]);
});

test('a page that cannot be trusted is recorded with its problem', async (t) => {
  const { outcomes, fetched, pages } = setUp(t);
  const unidentified = '<div data-to-posting="/inmueble/invented"></div>';

  await fetched(SEARCH, CARDS + unidentified, undefined, COLLECTION);
  await fetched('https://sign-in.example.test/', CARDS, undefined, COLLECTION);
  await fetched('https://www.adondevivir.com/', CARDS, undefined, COLLECTION);
  await fetched('https://urbania.pe/buscar/invented-general-results', CARDS, undefined, COLLECTION);
  await outcomes.recordFailure({ jobId: 'job', url: SEARCH, collection: COLLECTION }, 'HTTP status 403', 403);

  assert.deepEqual(pages.map(({ reading }) => reading.problem), [
    '1 listings with no stable id',
    'the page left the site of the search',
    'the page left the site of the search',
    'the page left the search',
    'HTTP status 403',
  ]);
});

test('a page with its number in the path is part of the search', async (t) => {
  const { fetched, pages } = setUp(t);
  const search = 'https://www.adondevivir.com/invented.html';
  const collection = { ...COLLECTION, search, page: 2, pages: 3, pageParam: '/invented-pagina-{{page}}.html' };
  const linked = `${CARDS}<a href="/invented-pagina-3.html">3</a>`;

  await fetched('https://www.adondevivir.com/invented-pagina-2.html', linked, undefined, collection);
  await fetched('https://www.adondevivir.com/other-pagina-2.html', linked, undefined, collection);

  assert.deepEqual(
    pages.map(({ reading }) => [reading.problem, reading.hasNextPage]),
    [[null, true], ['the page left the search', false]],
  );
});

test('a page past the end that redirects to the last one repeats its listings and has no next page', async (t) => {
  const { fetched, pages } = setUp(t);
  const pager = ['PAGING_PREVIOUS', 'PAGING_1', 'PAGING_2', 'PAGING_3'].map((name) => `<a data-qa="${name}" href="${SEARCH}"></a>`);
  const html = CARDS + pager.join('');

  await fetched(`${SEARCH}?page=3`, html, undefined, { ...COLLECTION, page: 3, pages: 10 });
  await fetched(`${SEARCH}?page=3`, html, undefined, { ...COLLECTION, page: 5, pages: 10 });

  const lastPage = { problem: null, listings: CARD_KEYS, unread: [], hasNextPage: false };
  assert.deepEqual(pages.map(({ reading }) => reading), [lastPage, lastPage]);
});

test('a later page that ends at page 1 needs review, keeps its listings and leaves the run incomplete', async (t) => {
  const inPath = 'https://www.adondevivir.com/invented.html';
  const byPath = { search: inPath, pageParam: '/invented-pagina-{{page}}.html' };
  const cases = [
    { ...byPath, url: inPath },
    { ...byPath, url: 'https://www.adondevivir.com/invented-pagina-1.html' },
    { search: SEARCH, pageParam: 'page', url: SEARCH },
    { search: SEARCH, pageParam: 'page', url: `${SEARCH}?page=1` },
  ];
  const { fetched, pages, listings, logged } = setUp(t);

  for (const { url, search, pageParam } of cases) {
    const collection = { ...COLLECTION, search, pageParam, page: 3, pages: 10 };
    const outcome = await fetched(url, CARDS, undefined, collection);

    assert.equal(outcome.state, 'needs_review', url);
    assert.equal(outcome.reason, 'page 3 ended at page 1', url);
  }

  assert.equal(listings.length, cases.length);
  assert.deepEqual(
    logged().map(({ state, reason, saved }) => [state, reason, saved]),
    cases.map(() => ['needs_review', 'page 3 ended at page 1', 2]),
  );
  assert.deepEqual(
    pages.map(({ reading }) => [reading.problem, reading.hasNextPage]),
    cases.map(() => ['page 3 ended at page 1', false]),
  );
  assert.equal(whyIncomplete([{ ...pages[0].reading, page: 3 }], false), 'page 3: page 3 ended at page 1');
});

test('a later page that ends at page 1 without listings says so, not that it is empty', async (t) => {
  const { fetched, pages } = setUp(t);

  const outcome = await fetched(SEARCH, '<p>nothing here</p>', undefined, { ...COLLECTION, page: 2 });

  assert.equal(outcome.reason, 'page 2 ended at page 1');
  assert.deepEqual(pages.map(({ reading }) => reading.problem), ['page 2 ended at page 1']);
});

test('the first page of a run may end at the search address', async (t) => {
  const { fetched, pages } = setUp(t);

  for (const page of [0, 1]) {
    const outcome = await fetched(SEARCH, CARDS, undefined, { ...COLLECTION, page });
    assert.equal(outcome.state, 'completed');
  }

  assert.deepEqual(pages.map(({ reading }) => reading.problem), [null, null]);
});

test('a later page outside the search keeps that as its problem', async (t) => {
  const { fetched, pages } = setUp(t);
  const collection = { ...COLLECTION, page: 2 };

  await fetched('https://www.adondevivir.com/', CARDS, undefined, collection);
  await fetched('https://urbania.pe/buscar/invented-general-results', CARDS, undefined, collection);

  assert.deepEqual(pages.map(({ reading }) => reading.problem), [
    'the page left the site of the search',
    'the page left the search',
  ]);
});

test('a reprocessed page that ended at page 1 still needs review', async (t) => {
  const { outcomes, correctedListings } = setUp(t);
  const result = { jobId: 'job', url: SEARCH, html: CARDS, statusCode: 200, fetchedAt: new Date(FETCHED_AT) };

  const outcome = await outcomes.recordReprocessed(result, { ...COLLECTION, page: 2 });

  assert.equal(outcome.state, 'needs_review');
  assert.equal(outcome.reason, 'page 2 ended at page 1');
  assert.equal(correctedListings.length, 1);
});

test('a page after the first that does not exist is empty, not a problem', async (t) => {
  const { outcomes, pages } = setUp(t);
  const fail = (page: number, status: number) =>
    outcomes.recordFailure({ jobId: 'job', url: SEARCH, collection: { ...COLLECTION, page } }, `HTTP status ${status}`, status);

  await fail(2, 404);
  await fail(1, 404);
  await fail(2, 500);

  assert.deepEqual(pages.map(({ reading }) => reading.problem), [null, 'HTTP status 404', 'HTTP status 500']);
  assert.deepEqual(pages[0].reading, { problem: null, listings: [], unread: [], hasNextPage: false });
});

test('a run of one page has a next page when a link of the search has any higher number', async (t) => {
  const { fetched, pages } = setUp(t);
  const linked = `${CARDS}<a href="?pagina=2">2</a>`;

  await fetched(`${SEARCH}?page=1`, linked, undefined, { ...COLLECTION, pages: 1, pageParam: 'page' });
  await fetched(`${SEARCH}?page=1`, linked, undefined, { ...COLLECTION, pages: 2, pageParam: 'page' });

  assert.deepEqual(pages.map(({ reading }) => reading.hasNextPage), [true, false]);
});

test('a page is not recorded without a collection, for a product search or when its listings were not stored', async (t) => {
  const { outcomes, fetched, pages } = setUp(t);
  const products = { ...COLLECTION, search: CATEGORY };

  await fetched(SEARCH, CARDS);
  await fetched(CATEGORY, '', { data: [kettle] }, products);
  await outcomes.recordFailure({ jobId: 'job', url: CATEGORY, collection: products }, 'HTTP status 403');
  assert.deepEqual(pages, []);

  const refused = setUp(t, new Error('invented database outage'));
  await assert.rejects(refused.fetched(SEARCH, CARDS, undefined, COLLECTION));
  assert.deepEqual(refused.pages, []);
});

test('a RoommatesPeru list page is one page, and a short read of it is logged and recorded', async (t) => {
  const { fetched, listings, pages, logged } = setUp(t);
  const search = 'https://roommatesperu.com/buscar';
  const collection = { search, startedAt: '2026-01-02T03:00:00.000Z', page: 1, pages: 1 };
  const html = readFileSync(join(__dirname, 'fixtures', 'roommates-peru-search.html'), 'utf-8');
  const shortfall = 'the page counts 7 listings and 5 were read';

  await fetched(search, html.replace('5 anuncios', '7 anuncios'), undefined, collection);

  assert.deepEqual(listings, [{ ids: ['ab12', 'cd34', 'ef56', 'gh78', 'ij90'], observedAt: FETCHED_AT }]);
  assert.deepEqual(logged(), [outcomeOf(search, { reason: shortfall, saved: 5 })]);
  assert.deepEqual(pages.map(({ reading }) => [reading.problem, reading.hasNextPage]), [[shortfall, false]]);
});

test('recordReprocessed uses the correction stores and never calls save or recordPage', async (t) => {
  const { outcomes, products, correctedProducts, listings, correctedListings, pages } = setUp(t);

  await outcomes.recordReprocessed({
    jobId: 'job',
    url: SEARCH,
    html: CARDS,
    statusCode: 200,
    fetchedAt: new Date(FETCHED_AT),
  });
  await outcomes.recordReprocessed({
    jobId: 'job',
    url: CATEGORY,
    html: '',
    extractedData: { productData: JSON.stringify([kettle]) },
    statusCode: 200,
    fetchedAt: new Date(FETCHED_AT),
  });

  assert.deepEqual(listings, []);
  assert.deepEqual(products, []);
  assert.deepEqual(pages, []);
  assert.deepEqual(correctedListings, [{ ids: ['900000001', '900000002'], observedAt: FETCHED_AT }]);
  assert.deepEqual(correctedProducts, [{ ids: ['900001'], observedAt: FETCHED_AT }]);
});

test('asks for the next page only when the collection store says to continue', async (t) => {
  const nextPages: PageRequest[] = [{ url: `${SEARCH}?page=2`, collection: { ...COLLECTION, page: 2 } }];
  const stop = setUp(t, undefined, { recordPageResult: false });
  await stop.fetched(SEARCH, CARDS, undefined, COLLECTION, nextPages);
  assert.deepEqual(stop.requested, []);
  assert.deepEqual(stop.pages[0].run, { hasNextPages: true, isRefused: false });

  const go = setUp(t, undefined, { recordPageResult: true });
  await go.fetched(SEARCH, CARDS, undefined, COLLECTION, nextPages);
  assert.deepEqual(go.requested, [nextPages]);
});

test('treats 403 as a refusal and 404 after page 1 as not refused', async (t) => {
  const nextPages: PageRequest[] = [{ url: `${SEARCH}?page=3`, collection: { ...COLLECTION, page: 3 } }];
  const page2 = { ...COLLECTION, page: 2 };
  const refused = setUp(t, undefined, { recordPageResult: false });
  await refused.outcomes.recordFailure({ jobId: 'job', url: SEARCH, collection: page2, nextPages }, 'HTTP 403', 403);
  assert.deepEqual(refused.pages[0].run, { hasNextPages: true, isRefused: true });

  const pastEnd = setUp(t, undefined, { recordPageResult: false });
  await pastEnd.outcomes.recordFailure({ jobId: 'job', url: SEARCH, collection: page2, nextPages }, 'HTTP 404', 404);
  assert.deepEqual(pastEnd.pages[0].run, { hasNextPages: true, isRefused: false });
  assert.equal(pastEnd.pages[0].reading.problem, null);
});

test('closes the collection when the next page is not accepted and propagates request errors', async (t) => {
  const nextPages: PageRequest[] = [{ url: `${SEARCH}?page=2`, collection: { ...COLLECTION, page: 2 } }];
  const rejected = setUp(t, undefined, { recordPageResult: true, requestResult: 'blocked' });
  await rejected.fetched(SEARCH, CARDS, undefined, COLLECTION, nextPages);
  assert.deepEqual(rejected.unaccepted, [{ collection: COLLECTION, reason: 'page 2 was not accepted: blocked' }]);

  const down = setUp(t, undefined, { recordPageResult: true, requestError: new Error('fetch-api down') });
  await assert.rejects(down.fetched(SEARCH, CARDS, undefined, COLLECTION, nextPages), /fetch-api down/);
});

test('non-real-estate searches keep requesting next pages unless refused, and reprocessing requests nothing', async (t) => {
  const productCollection: CollectionPage = {
    search: CATEGORY,
    startedAt: '2026-01-02T03:00:00.000Z',
    page: 1,
    pages: 2,
  };
  const nextPages: PageRequest[] = [{ url: `${CATEGORY}?page=2`, collection: { ...productCollection, page: 2 } }];
  const ok = setUp(t);
  await ok.fetched(CATEGORY, '', { productData: JSON.stringify([kettle]) }, productCollection, nextPages);
  assert.deepEqual(ok.requested, [nextPages]);

  const refused = setUp(t);
  await refused.outcomes.recordFailure(
    { jobId: 'job', url: CATEGORY, collection: productCollection, nextPages },
    'HTTP 403',
    403,
  );
  assert.deepEqual(refused.requested, []);

  const reprocessed = setUp(t, undefined, { recordPageResult: true });
  await reprocessed.outcomes.recordReprocessed(
    { jobId: 'job', url: SEARCH, html: CARDS, statusCode: 200, fetchedAt: new Date(FETCHED_AT) },
    COLLECTION,
  );
  assert.deepEqual(reprocessed.requested, []);
  assert.deepEqual(reprocessed.pages, []);
});

test('the photos of a page go on with its site, its collection and the listings that were accepted', async (t) => {
  const { outcomes, fetched, photoPages } = setUp(t);
  const result = { jobId: 'job', url: SEARCH, html: CARDS, statusCode: 200, fetchedAt: new Date(FETCHED_AT) };

  await fetched(SEARCH, CARDS, undefined, COLLECTION);
  await outcomes.recordReprocessed(result, COLLECTION);

  assert.deepEqual(photoPages.map(({ kind }) => kind), ['fetched', 'reprocessed']);
  for (const { page } of photoPages) {
    assert.deepEqual([page.jobId, page.site, page.collection], ['job', 'urbania.pe', COLLECTION]);
    assert.deepEqual(page.galleries.map(({ listing }) => listing), CARD_KEYS);
  }
});

test('photos are left alone without a collection, off the search and for a product page', async (t) => {
  const { outcomes, fetched, photoPages } = setUp(t);
  const elsewhere = 'https://urbania.pe/buscar/invented-general-results';
  const result = { jobId: 'job', url: elsewhere, html: CARDS, statusCode: 200, fetchedAt: new Date(FETCHED_AT) };

  await fetched(SEARCH, CARDS);
  await fetched('https://www.adondevivir.com/', CARDS, undefined, COLLECTION);
  await fetched(elsewhere, CARDS, undefined, COLLECTION);
  await fetched(CATEGORY, '', { data: [kettle] }, { ...COLLECTION, search: CATEGORY });
  await outcomes.recordReprocessed(result, COLLECTION);

  assert.deepEqual(photoPages, []);
});

test('photos that cannot be saved reach the caller after the homes, the page and the next page', async (t) => {
  const photoError = new Error('invented photo outage');
  const { fetched, listings, pages, requested } = setUp(t, undefined, { recordPageResult: true, photoError });
  const nextPages = [{ page: 2 } as unknown as PageRequest];

  await assert.rejects(fetched(SEARCH, CARDS, undefined, COLLECTION, nextPages), photoError);

  assert.deepEqual([listings.length, pages.length], [1, 1]);
  assert.deepEqual(requested, [nextPages]);
});

const PROJECT_SEARCH = 'https://nexoinmobiliario.pe/departamentos/valle-inventado';
const PROJECT_PAGE = readFileSync(join(__dirname, 'fixtures', 'nexoinmobiliario-projects.html'), 'utf-8');
const PROJECT_COLLECTION: CollectionPage = { ...COLLECTION, search: PROJECT_SEARCH, pages: 1 };

test('a page of projects saves projects and their photos, never as homes, and records its search', async (t) => {
  const { fetched, projects, listings, photoPages, projectPhotoPages, pages, logged } = setUp(t);

  await fetched(PROJECT_SEARCH, PROJECT_PAGE, undefined, PROJECT_COLLECTION);

  assert.deepEqual(projects, [{ ids: ['INV-1'], observedAt: FETCHED_AT, search: PROJECT_SEARCH }]);
  assert.deepEqual([listings, photoPages], [[], []]);
  assert.deepEqual(
    projectPhotoPages.map(({ kind, page }) => [kind, page.site, page.galleries.map(({ listing }) => listing)]),
    [['fetched', 'nexoinmobiliario.pe', [['nexoinmobiliario.pe', 'INV-1', 'sale']]]],
  );
  assert.deepEqual(
    pages.map(({ reading }) => [reading.problem, reading.listings, reading.unread]),
    [['1 listings with no stable id', [['nexoinmobiliario.pe', 'INV-1', 'sale']], []]],
  );
  assert.equal(logged().at(-1).state, 'completed');
});

test('a reprocessed page saves its projects with the search it was collected for', async (t) => {
  const { outcomes, projects, pages, photoPages, projectPhotoPages } = setUp(t);
  const result = { jobId: 'job', url: PROJECT_SEARCH, html: PROJECT_PAGE, fetchedAt: new Date(FETCHED_AT) };

  await outcomes.recordReprocessed(result, PROJECT_COLLECTION);

  assert.deepEqual(projects, [{ ids: ['INV-1'], observedAt: FETCHED_AT, search: PROJECT_SEARCH }]);
  assert.deepEqual([pages, photoPages, projectPhotoPages.map(({ kind }) => kind)], [[], [], ['reprocessed']]);
});

test('projects of a page that left its search, or was asked for alone, are linked to no search', async (t) => {
  const { fetched, projects } = setUp(t);

  await fetched('https://nexoinmobiliario.pe/departamentos/otro-valle', PROJECT_PAGE, undefined, PROJECT_COLLECTION);
  await fetched(PROJECT_SEARCH, PROJECT_PAGE);

  assert.deepEqual(projects.map(({ search }) => search), [null, null]);
});

test('a page without structured projects ends as needs_review and as a failed page of its search', async (t) => {
  const { fetched, projects, pages, logged } = setUp(t);

  await fetched(PROJECT_SEARCH, '<p>Proyecto en venta</p>', undefined, PROJECT_COLLECTION);

  const { state, reason } = logged().at(-1);
  assert.deepEqual(
    [state, reason],
    ['needs_review', 'No listings extracted: no projects in the structured data of the page'],
  );
  assert.deepEqual(projects, []);
  assert.deepEqual(
    pages.map(({ reading }) => [reading.problem, reading.listings]),
    [['no projects in the structured data of the page', []]],
  );
});

test('notes advert card hashes after recordFetched and never on recordReprocessed', async (t) => {
  t.mock.method(console, 'log', () => {});
  const recorded: { site: string; count: number; parserVersion: number }[] = [];
  const outcomes = new JobOutcomeService(
    { saveProducts: async () => 0, correctProducts: async () => 0 },
    { saveListings: async (rows) => rows.length, correctListings: async (rows) => rows.length },
    { recordPage: async () => false, closeUnaccepted: async () => {} },
    { request: async () => null },
    { saveFetched: async () => {}, saveReprocessed: async () => {} },
    { saveProjects: async () => 0 },
    { saveFetched: async () => {}, saveReprocessed: async () => {} },
    async (site, listings, _galleries, parserVersion) => {
      recorded.push({ site, count: listings.length, parserVersion });
    },
  );
  const result = { jobId: 'job', url: SEARCH, html: CARDS, fetchedAt: new Date(FETCHED_AT) };

  await outcomes.recordFetched(result, COLLECTION);
  await outcomes.recordFetched(result);
  await outcomes.recordFetched({ ...result, url: 'https://urbania.pe/inmueble/inventado-1' }, COLLECTION);
  await outcomes.recordReprocessed(result, COLLECTION);

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].site, 'urbania.pe');
  assert.ok(recorded[0].count > 0);
  assert.ok(recorded[0].parserVersion > 0);
});
