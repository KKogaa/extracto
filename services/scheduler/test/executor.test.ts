import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { ApiClientService } from '../src/services/api-client.service';
import { ExecutorService } from '../src/services/executor.service';
import type { Action, CollectionPage, PageRequest, ScrapeSchedule } from '../src/types/schedule.types';

const submissions = async (scrapeConfig: Partial<ScrapeSchedule['scrapeConfig']>, answers: { success: boolean; error: string }[] = [], startedAt?: Date) => {
  const submit = mock.method(ApiClientService.prototype, 'submitScrapeJob', async () => answers.shift() ?? { success: true, jobId: 'job-test' });
  mock.method(console, 'log', () => {});
  const schedule: ScrapeSchedule = {
    id: 'invented',
    name: 'Invented schedule',
    enabled: true,
    schedule: '0 0 * * *',
    scrapeConfig: {
      baseUrl: 'https://listings.test/search',
      actions: [{ type: 'navigate', url: '{{url}}' }],
      rateLimit: { delayBetweenPages: 0, batchSize: 2 },
      ...scrapeConfig,
    },
  };

  await new ExecutorService().executeSchedule(schedule, startedAt);

  submit.mock.restore();
  return submit.mock.calls.map(
    (call) =>
      call.arguments as unknown as [
        url: string,
        actions: Action[],
        options: unknown,
        collection: CollectionPage,
        nextPages: PageRequest[] | undefined,
      ],
  );
};

test('submits only the first page per search, carrying the rest in nextPages with each page URL filled into its actions', async () => {
  const [[url, actions, , , nextPages]] = await submissions({ pagination: { enabled: true, startPage: 1, endPage: 3 } });

  assert.equal(url, 'https://listings.test/search');
  assert.equal(actions[0].url, 'https://listings.test/search');
  assert.deepEqual(
    nextPages?.map((page) => [page.url, page.actions?.[0].url, page.collection.page]),
    [
      ['https://listings.test/search?page=2', 'https://listings.test/search?page=2', 2],
      ['https://listings.test/search?page=3', 'https://listings.test/search?page=3', 3],
    ],
  );
});

test('a run that starts at page 0 opens the search itself and carries page 1 in nextPages', async () => {
  const [[url, , , , nextPages]] = await submissions({ pagination: { enabled: true, startPage: 0, endPage: 1 } });

  assert.deepEqual([url, ...(nextPages ?? []).map((page) => page.url)], [
    'https://listings.test/search',
    'https://listings.test/search?page=1',
  ]);
});

test('a run that starts after page 1 opens that page with no nextPages', async () => {
  const [[url, , , , nextPages]] = await submissions({ pagination: { enabled: true, startPage: 2, endPage: 2 } });

  assert.equal(url, 'https://listings.test/search?page=2');
  assert.equal(nextPages, undefined);
});

test('every search of a plan is submitted once with its own collection and nextPages', async () => {
  const submitted = await submissions({
    baseUrl: 'https://listings.test/rooms/{{search}}',
    searches: ['north', 'south'],
    pagination: { enabled: true, startPage: 1, endPage: 2, pageParam: '/rooms/{{search}}/{{page}}' },
  });

  const flattened = submitted.flatMap(([url, , , collection, nextPages]) => [
    { url, ...collection },
    ...(nextPages ?? []).map((page) => ({ url: page.url, ...page.collection })),
  ]);
  assert.equal(submitted.length, 2);
  assert.deepEqual(
    flattened.map(({ url, search, page, pages, pageParam }) => [url, search, page, pages, pageParam]),
    ['north', 'south'].flatMap((name) => {
      const search = `https://listings.test/rooms/${name}`;
      const pageParam = `/rooms/${name}/{{page}}`;
      return [[search, search, 1, 2, pageParam], [`${search}/2`, search, 2, 2, pageParam]];
    }),
  );
  assert.equal(new Set(flattened.map(({ startedAt }) => startedAt)).size, 1);
});

test('waits between all batches of searches', async (t) => {
  const wait = t.mock.method(globalThis, 'setTimeout', (callback: () => void) => callback());
  await submissions({
    searches: ['north', 'south', 'east'],
    baseUrl: 'https://listings.test/{{search}}',
    rateLimit: { delayBetweenPages: 1, delayBetweenBatches: 8, batchSize: 1 },
  });

  assert.deepEqual(wait.mock.calls.map(({ arguments: [, delay] }) => delay), [8, 8]);
});

test('a refused search does not stop the others', async (t) => {
  const refused = t.mock.method(console, 'error', () => {});
  const submitted = await submissions({ searches: ['north', 'south'], baseUrl: 'https://listings.test/{{search}}' }, [{ success: false, error: 'HTTP 403' }]);

  assert.equal(submitted.length, 2);
  assert.deepEqual(refused.mock.calls.map(({ arguments: [line] }) => line), ['     ❌ https://listings.test/north: HTTP 403']);
});

test('every page of a search names the same collection', async () => {
  const before = new Date().toISOString();
  const [[, , , collection, nextPages]] = await submissions({ pagination: { enabled: true, startPage: 1, endPage: 3, pageParam: 'pagina' } });

  const { startedAt } = collection;
  assert.ok(startedAt >= before && startedAt <= new Date().toISOString());
  assert.deepEqual(
    [collection, ...(nextPages ?? []).map((page) => page.collection)],
    [1, 2, 3].map((page) => ({ search: 'https://listings.test/search', startedAt, page, pages: 3, pageParam: 'pagina' })),
  );
});

test('a page in the path is filled into it, and the first page is the search itself', async () => {
  const pageParam = '/search-pagina-{{page}}.html';
  const [[url, actions, , collection, nextPages]] = await submissions({
    baseUrl: 'https://listings.test/search.html',
    pagination: { enabled: true, startPage: 1, endPage: 3, pageParam },
  });

  const pages = [{ url, actions, collection }, ...(nextPages ?? [])];
  const urls = ['search.html', 'search-pagina-2.html', 'search-pagina-3.html'].map((path) => `https://listings.test/${path}`);
  assert.deepEqual(pages.map((page) => [page.url, page.actions?.[0].url]), urls.map((u) => [u, u]));
  assert.deepEqual(
    pages.map(({ collection: { search, page, pages: total, pageParam: param } }) => ({ search, page, pages: total, pageParam: param })),
    [1, 2, 3].map((page) => ({ search: 'https://listings.test/search.html', page, pages: 3, pageParam })),
  );
});

test('a schedule without pagination submits a collection of one page with no nextPages', async () => {
  const [[url, actions, , { startedAt, ...collection }, nextPages]] = await submissions({});

  assert.equal(url, 'https://listings.test/search');
  assert.equal(actions[0].url, url);
  assert.equal(new Date(startedAt).toISOString(), startedAt);
  assert.deepEqual(collection, { search: url, page: 1, pages: 1 });
  assert.equal(nextPages, undefined);
});

test('a run given its start time names it on every page', async () => {
  const startedAt = new Date('2026-01-02T05:00:00.000Z');
  const [[, , , collection, nextPages]] = await submissions({ pagination: { enabled: true, startPage: 1, endPage: 3 } }, [], startedAt);

  const names = [collection, ...(nextPages ?? []).map((page) => page.collection)].map((page) => page.startedAt);
  assert.deepEqual(names, Array(3).fill('2026-01-02T05:00:00.000Z'));
});
