import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import cron from 'node-cron';
import { CONFIG } from '../src/config';
import { ApiClientService } from '../src/services/api-client.service';
import { SchedulerService } from '../src/services/scheduler.service';
import type { CollectionPage } from '../src/types/schedule.types';

const DUE = '2026-01-02T05:00:00.000Z';
const SEARCHES = ['north', 'south', 'east', 'west'];
const HOUR_MS = 60 * 60 * 1000;

const after = (ms: number) => new Date(Date.parse(DUE) + ms);
const pageOf = (name: string) => `https://listings.test/${name} ${DUE} 1`;
const EVERY_SEARCH = SEARCHES.map(pageOf);

const setUp = (t: TestContext, { enabled = true } = {}) => {
  const schedulesDir = mkdtempSync(join(tmpdir(), 'extracto-schedules-'));
  const configuredDir = CONFIG.scheduler.schedulesDir;
  CONFIG.scheduler.schedulesDir = schedulesDir;
  t.after(() => {
    CONFIG.scheduler.schedulesDir = configuredDir;
    rmSync(schedulesDir, { recursive: true });
  });
  writeFileSync(
    join(schedulesDir, 'invented.json'),
    JSON.stringify({
      id: 'invented',
      name: 'Invented plan',
      enabled,
      schedule: '0 0 * * *',
      scrapeConfig: {
        baseUrl: 'https://listings.test/{{search}}',
        searches: SEARCHES,
        pagination: { enabled: true, startPage: 1, endPage: 3 },
        actions: [{ type: 'navigate', url: '{{url}}' }],
        rateLimit: { delayBetweenPages: 0, batchSize: 1 },
      },
    }),
  );
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const ticks: (() => void)[] = [];
  t.mock.method(cron, 'schedule', (_expression: string, tick: () => void) => {
    ticks.push(tick);
    return { stop: () => {} };
  });

  const submitted: string[] = [];
  const api = { answersLeft: Infinity, stopped: () => {} };
  t.mock.method(
    ApiClientService.prototype,
    'submitScrapeJob',
    async (_url: string, _actions: unknown, _options: unknown, { search, startedAt, page }: CollectionPage) => {
      if (api.answersLeft === 0) {
        api.stopped();
        return new Promise(() => {});
      }
      api.answersLeft -= 1;
      submitted.push(`${search} ${startedAt} ${page}`);
      return { success: true, jobId: 'job-test' };
    },
  );

  const start = () => {
    const scheduler = new SchedulerService();
    scheduler.loadSchedules();
    scheduler.registerSchedules();
    return scheduler;
  };
  return { api, start, submitted, ticks };
};

test('a restart before anything was submitted submits every search once, as the run that was due', async (t) => {
  const { start, submitted } = setUp(t);

  await start().resumeRuns(after(60_000));

  assert.deepEqual(submitted, EVERY_SEARCH);
});

test('a restart during a run submits the missing searches as pages of the same run', async (t) => {
  const { api, start, submitted, ticks } = setUp(t);
  t.mock.timers.enable({ apis: ['Date'], now: after(400) });
  start();
  const killed = new Promise<void>((resolve) => (api.stopped = resolve));
  api.answersLeft = 2;
  ticks[0]();
  await killed;
  assert.deepEqual(submitted, EVERY_SEARCH.slice(0, 2));

  api.answersLeft = Infinity;
  await start().resumeRuns(after(60_000));

  assert.deepEqual([...new Set(submitted)], EVERY_SEARCH);
});

test('a restart after a finished run names only pages that were already accepted', async (t) => {
  const { start, submitted } = setUp(t);
  await start().resumeRuns(after(0));
  const accepted = new Set(submitted);

  await start().resumeRuns(after(HOUR_MS));

  assert.deepEqual(new Set(submitted), accepted);
});

test('a run is resumed until two hours after its start, and not later', async (t) => {
  const { start, submitted } = setUp(t);

  await start().resumeRuns(after(2 * HOUR_MS + 1));
  assert.deepEqual(submitted, []);

  await start().resumeRuns(after(2 * HOUR_MS));
  assert.deepEqual(submitted, EVERY_SEARCH);
});

test('a disabled plan is never resumed', async (t) => {
  const { start, submitted } = setUp(t, { enabled: false });

  await start().resumeRuns(after(60_000));

  assert.deepEqual(submitted, []);
});

test('a scheduled start and a resume at the same time are one run', async (t) => {
  const { start, submitted, ticks } = setUp(t);
  t.mock.timers.enable({ apis: ['Date'], now: after(0) });
  const scheduler = start();

  const resumed = scheduler.resumeRuns();
  ticks[0]();
  await resumed;

  assert.deepEqual(submitted, EVERY_SEARCH);
});
