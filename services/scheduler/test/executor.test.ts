import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { ApiClientService } from '../src/services/api-client.service';
import { ExecutorService } from '../src/services/executor.service';
import type { Action, ScrapeSchedule } from '../src/types/schedule.types';

test('submits one job per page with the page URL filled into the actions', async () => {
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
      pagination: { enabled: true, startPage: 1, endPage: 3 },
      actions: [{ type: 'navigate', url: '{{url}}' }],
      rateLimit: { delayBetweenPages: 0, batchSize: 2 },
    },
  };

  await new ExecutorService().executeSchedule(schedule);

  const submitted = submit.mock.calls.map((call) => {
    const [url, actions] = call.arguments as unknown as [string, Action[]];
    return [url, actions[0].url];
  });
  assert.deepEqual(
    submitted,
    [1, 2, 3].map((page) => {
      const url = `https://listings.test/search?page=${page}`;
      return [url, url];
    }),
  );
});
