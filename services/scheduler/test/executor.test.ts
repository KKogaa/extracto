import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { ApiClientService } from '../src/services/api-client.service';
import { ExecutorService } from '../src/services/executor.service';
import type { Action, CollectionPage, ScrapeSchedule } from '../src/types/schedule.types';

const submissions = async (scrapeConfig: Partial<ScrapeSchedule['scrapeConfig']>) => {
  const submit = mock.method(ApiClientService.prototype, 'submitScrapeJob', async () => ({
    success: true,
    jobId: 'job-test',
  }));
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

  await new ExecutorService().executeSchedule(schedule);

  submit.mock.restore();
  return submit.mock.calls.map(
    (call) => call.arguments as unknown as [url: string, actions: Action[], options: unknown, collection: CollectionPage],
  );
};

test('submits one job per page with the page URL filled into the actions', async () => {
  const submitted = await submissions({ pagination: { enabled: true, startPage: 1, endPage: 3 } });

  assert.deepEqual(
    submitted.map(([url, actions]) => [url, actions[0].url]),
    [1, 2, 3].map((page) => {
      const url = `https://listings.test/search?page=${page}`;
      return [url, url];
    }),
  );
});

test('every page of a run names the same collection', async () => {
  const before = new Date().toISOString();
  const submitted = await submissions({ pagination: { enabled: true, startPage: 1, endPage: 3, pageParam: 'pagina' } });

  const [{ startedAt }] = submitted.map(([, , , collection]) => collection);
  assert.ok(startedAt >= before && startedAt <= new Date().toISOString());
  assert.deepEqual(
    submitted.map(([, , , collection]) => collection),
    [1, 2, 3].map((page) => ({ search: 'https://listings.test/search', startedAt, page, pages: 3, pageParam: 'pagina' })),
  );
});

test('a page in the path is filled into it, and the first page is the search itself', async () => {
  const pageParam = '/search-pagina-{{page}}.html';
  const submitted = await submissions({
    baseUrl: 'https://listings.test/search.html',
    pagination: { enabled: true, startPage: 1, endPage: 3, pageParam },
  });

  const urls = ['search.html', 'search-pagina-2.html', 'search-pagina-3.html'].map((path) => `https://listings.test/${path}`);
  assert.deepEqual(submitted.map(([url, actions]) => [url, actions[0].url]), urls.map((url) => [url, url]));
  assert.deepEqual(
    submitted.map(([, , , { search, page, pages, pageParam }]) => ({ search, page, pages, pageParam })),
    [1, 2, 3].map((page) => ({ search: 'https://listings.test/search.html', page, pages: 3, pageParam })),
  );
});

test('a schedule without pagination submits a collection of one page', async () => {
  const [[url, , , { startedAt, ...collection }]] = await submissions({});

  assert.equal(url, 'https://listings.test/search');
  assert.equal(new Date(startedAt).toISOString(), startedAt);
  assert.deepEqual(collection, { search: url, page: 1, pages: 1 });
});
