import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('under npm test the database is in memory, and the raw page settings come from the .env file', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'config-test-'));
  const start = process.cwd();
  t.after(async () => {
    process.chdir(start);
    await rm(folder, { recursive: true });
  });
  await writeFile(
    join(folder, '.env'),
    'TURSO_DATABASE_URL=libsql://invented-db.invalid\nTURSO_AUTH_TOKEN=invented-token\nDOTENV_WAS_READ=yes\n' +
      'MONGODB_URL=mongodb://invented-db.invalid\nMONGODB_USER=invented-user\nMONGODB_PASSWORD=invented-password\n' +
      'RAW_PAGES_RETENTION_DAYS=14 days\nRAW_PAGES_MAX_GB=\n' +
      'RUN_ALERT_TELEGRAM_BOT_TOKEN=invented-token\nRUN_ALERT_TELEGRAM_CHAT_ID=42\n' +
      'PHOTO_COPIES_R2_ENDPOINT=https://r2.example.test\nPHOTO_COPIES_R2_BUCKET=invented-bucket\n' +
      'PHOTO_COPIES_R2_ACCESS_KEY_ID=invented-id\nPHOTO_COPIES_R2_SECRET_ACCESS_KEY=invented-secret\n',
  );
  process.chdir(folder);

  // A real token exported in the shell must not reach a failing assertion's output.
  delete process.env.RUN_ALERT_TELEGRAM_BOT_TOKEN;
  delete process.env.RUN_ALERT_TELEGRAM_CHAT_ID;
  delete process.env.PHOTO_COPIES_R2_ENDPOINT;
  delete process.env.PHOTO_COPIES_R2_BUCKET;
  delete process.env.PHOTO_COPIES_R2_ACCESS_KEY_ID;
  delete process.env.PHOTO_COPIES_R2_SECRET_ACCESS_KEY;

  const { CONFIG } = await import('../src/config');

  assert.equal(process.env.DOTENV_WAS_READ, 'yes');
  assert.deepEqual(CONFIG.turso, { url: ':memory:', authToken: '' });
  const { url, user, password, retentionDays, maxGb } = CONFIG.mongodb;
  assert.ok(Number.isNaN(retentionDays));
  assert.equal(maxGb, 10);
  assert.deepEqual(
    { url, user, password },
    { url: process.env.MONGODB_URL, user: process.env.MONGODB_USER, password: process.env.MONGODB_PASSWORD },
  );
  assert.deepEqual(CONFIG.fetchApi, { baseUrl: 'http://localhost:3000', timeoutMs: 9_000 });
  assert.deepEqual(CONFIG.collections, {
    abandonedAfterMs: 24 * 60 * 60 * 1000,
    abandonedCheckIntervalMs: 60 * 60 * 1000,
    minFailedInARow: 2,
    confirmedNextLinkHosts: ['urbania.pe'],
  });
  assert.deepEqual(CONFIG.photoCopies.r2, {
    endpoint: 'https://r2.example.test',
    bucket: 'invented-bucket',
    accessKeyId: 'invented-id',
    secretAccessKey: 'invented-secret',
    timeoutMs: 30_000,
  });
  assert.equal(CONFIG.photoCopies.checkedUntil, '');
  assert.equal(CONFIG.photoCopies.maxTries, 3);
  assert.equal(CONFIG.photoCopies.batchSize, 40);
  assert.deepEqual(CONFIG.telegramAlert, {
    apiUrl: 'https://api.telegram.org',
    botToken: 'invented-token',
    chatId: '42',
    timeoutMs: 9_000,
  });
  assert.deepEqual(CONFIG.runCheck, {
    failedShare: 0.5,
    newHomesShare: 0.2,
    deadlineMs: 6 * 60 * 60 * 1000,
    minEarlierRuns: 3,
    minMedianNewHomes: 10,
    submissionSettleMs: 30 * 60 * 1000,
    lookbackMs: 48 * 60 * 60 * 1000,
  });
});

test('PHOTO_COPIES_CHECKED_UNTIL normalizes a valid UTC time and treats an invalid one as empty', async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (line: unknown) => void warnings.push(String(line)));
  const { parseCheckedUntil } = await import('../src/config');

  assert.equal(parseCheckedUntil(''), '');
  assert.equal(parseCheckedUntil(undefined), '');
  assert.equal(parseCheckedUntil('2026-12-28T12:00:00Z'), '2026-12-28T12:00:00.000Z');
  assert.equal(parseCheckedUntil('not-a-date'), '');
  assert.equal(parseCheckedUntil('2026-02-30T00:00:00Z'), '');
  assert.equal(warnings.length, 2);
});

test('home matching is off unless a known mode is set, and unknown rules are left out', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { CONFIG, parseMatchMode, parseMatchRules } = await import('../src/config');

  assert.deepEqual(CONFIG.homeMatching, { mode: 'off', rules: ['same-file'], intervalMs: 6 * 60 * 60 * 1000 });
  assert.deepEqual(['', ' report ', 'apply'].map(parseMatchMode), ['off', 'report', 'apply']);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(parseMatchMode('on'), 'off');
  assert.deepEqual(parseMatchRules('same-file, other'), ['same-file']);
  assert.deepEqual(parseMatchRules('other'), []);
  assert.equal(warn.mock.callCount(), 3);
});

test('the config loads with a checked time set', (t) => {
  const path = require.resolve('../src/config');
  const before = process.env.PHOTO_COPIES_CHECKED_UNTIL;
  t.after(() => {
    delete require.cache[path];
    if (before === undefined) delete process.env.PHOTO_COPIES_CHECKED_UNTIL;
    else process.env.PHOTO_COPIES_CHECKED_UNTIL = before;
  });
  process.env.PHOTO_COPIES_CHECKED_UNTIL = '2026-12-29T06:00:00Z';
  delete require.cache[path];

  const { CONFIG } = require('../src/config') as typeof import('../src/config');

  assert.equal(CONFIG.photoCopies.checkedUntil, '2026-12-29T06:00:00.000Z');
});
