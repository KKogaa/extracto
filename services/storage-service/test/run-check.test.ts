import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { AlertChannel } from '../src/services/alert-channel';
import type { PagePhotoCounts } from '../src/services/photo-counts';
import { RunCheck } from '../src/services/run-check';
import type { RunAlert, RunFlag, RunSummary } from '../src/services/run-verdict';
import type { DistrictRun } from '../src/turso/run-store';

const SETTINGS = {
  failedShare: 0.5,
  newHomesShare: 0.2,
  minEarlierRuns: 3,
  minMedianNewHomes: 10,
  deadlineMs: 6 * 60 * 60 * 1000,
  submissionSettleMs: 30 * 60 * 1000,
  lookbackMs: 48 * 60 * 60 * 1000,
};
const STARTED = '2026-01-02T00:00:00.000Z';
const minutesLater = (minutes: number) => new Date(Date.parse(STARTED) + minutes * 60 * 1000);

const district = (search: string, failed: number, open = false): DistrictRun => ({
  search,
  startedAt: STARTED,
  open,
  reason: failed > 0 ? 'page 1: page.goto: Timeout 30000ms exceeded' : null,
  pages: { expected: 2, failed, missing: 0 },
});

function setUp(t: TestContext, districts: DistrictRun[], channel?: AlertChannel, photoCounts: PagePhotoCounts[] = []) {
  const logged = t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const saved: { summary: RunSummary; flags: RunFlag[]; sent: boolean }[] = [];
  const sent: RunAlert[] = [];
  const store = {
    districtsStartedSince: async () => districts,
    summarizedSince: async () => saved.map(({ summary }) => summary),
    countHomes: async () => ({ listingsSaved: 3, newHomes: 1 }),
    photoCounts: async () => photoCounts,
    newHomesBefore: async () => [],
    save: async (summary: RunSummary, flags: RunFlag[]) => {
      saved.push({ summary, flags, sent: false });
    },
    unsentAlerts: async () =>
      saved.filter((row) => row.flags.length > 0 && !row.sent).map(({ summary, flags }) => ({ ...summary, flags })),
    markSent: async (summary: RunSummary) => {
      saved.filter((row) => row.summary.site === summary.site).forEach((row) => (row.sent = true));
    },
  };
  const working: AlertChannel = { send: async (alert) => void sent.push(alert) };
  const check = (minutes: number) =>
    new RunCheck(store, channel ?? working, () => 'one.example.test', SETTINGS, () => minutesLater(minutes));
  return { saved, sent, logged, errors, check };
}

test('a setting that is not a positive number stops the start', () => {
  const settings = { ...SETTINGS, deadlineMs: Number('6h') };

  assert.throws(() => new RunCheck({} as never, {} as never, () => undefined, settings), /RUN_ALERT/);
});

test('a judged run is summarized after it has settled, and alerts once', async (t) => {
  const { saved, sent, check } = setUp(t, [district('a', 2), district('b', 0)]);

  await check(29).run();
  assert.equal(saved.length, 0);
  await check(30).run();
  await check(31).run();

  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].summary.pages, { expected: 4, read: 2, failed: 2, missing: 0 });
  assert.deepEqual(sent.map(({ flags }) => flags), [[{ kind: 'mostly_failed', reason: 'the page timed out' }]]);
});

test('older runs are summarized first, so later ones are compared with them', async (t) => {
  const earlier = { ...district('a', 0), startedAt: '2026-01-01T12:00:00.000Z' };
  const { saved, check } = setUp(t, [district('a', 0), earlier]);

  await check(30).run();

  assert.deepEqual(saved.map(({ summary }) => summary.startedAt), [earlier.startedAt, STARTED]);
});

test('a run with an open district waits for the deadline', async (t) => {
  const { saved, check } = setUp(t, [district('a', 0), district('b', 0, true)]);

  await check(359).run();
  assert.equal(saved.length, 0);
  await check(360).run();

  assert.equal(saved.length, 1);
});

test('a good run is logged and sends nothing', async (t) => {
  const { sent, logged, check } = setUp(t, [district('a', 0)]);

  await check(30).run();

  assert.deepEqual(sent, []);
  assert.match(String(logged.mock.calls[0].arguments[0]), /"event":"run_summary".*"flagged":false/);
});

test('the photos of a run are logged once, added up for the site and without an address', async (t) => {
  const page = { allowed: true as const, listings: 30, listingsWithPhotos: 20, kept: 90 };
  const { logged, check } = setUp(t, [district('a', 0), district('b', 0)], undefined, [
    { ...page, dropped: [{ reason: 'not https', count: 2 }] },
    { ...page, dropped: [{ reason: 'not https', count: 1 }] },
  ]);

  await check(30).run();
  await check(31).run();

  const lines = logged.mock.calls.map(({ arguments: [line] }) => String(line)).filter((line) => line.includes('run_photos'));
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    {
      event: 'run_photos',
      site: 'one.example.test',
      startedAt: STARTED,
      allowed: true,
      listings: 60,
      listingsWithPhotos: 40,
      photosKept: 180,
      dropped: { 'not https': 3 },
    },
  ]);
  assert.ok(!lines[0].includes('http:') && !lines[0].includes('https:'));
});

test('an alert that cannot be sent is kept, logged without the message, and sent later', async (t) => {
  let down = true;
  const attempts: RunAlert[] = [];
  const channel: AlertChannel = {
    send: async (alert) => {
      attempts.push(alert);
      if (down) throw new Error('https://one.example.test/invented-secret');
    },
  };
  const { saved, errors, check } = setUp(t, [district('a', 2)], channel);

  await check(30).run();
  down = false;
  await check(31).run();
  await check(32).run();

  assert.equal(attempts.length, 2);
  assert.equal(saved[0].sent, true);
  assert.doesNotMatch(String(errors.mock.calls[0].arguments[0]), /invented-secret/);
});
