import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AdvertPageLoop } from '../src/advert-pages/advert-page-loop';
import type { AdvertPlan } from '../src/advert-pages/plan';
import { createTursoClient } from '../src/turso/client';
import { TursoAdvertPageStore } from '../src/turso/advert-page-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

const DOMAIN = 'roomver.com';
const DAY1 = new Date('2026-06-01T12:00:00.000Z');
const SETTINGS = { unansweredAfterMs: 60 * 60 * 1000, retryAfterMs: 24 * 60 * 60 * 1000, maxTries: 3 };

const PLAN: AdvertPlan = {
  domain: DOMAIN,
  host: 'www.roomver.com',
  pathPrefix: '/aquilerhabitaciones',
  loginPaths: /\/login/,
  paceMs: 60_000,
  dailyLimit: 2,
  firstBatch: 2,
  actions: [{ type: 'navigate', url: '{{url}}' }],
  reader: { version: 1, read: () => null },
};

async function setUp(t: TestContext, records: unknown[] | null) {
  const folder = mkdtempSync(join(tmpdir(), 'advert-loop-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const recordsPath = join(folder, 'permissions.json');
  if (records !== null) writeFileSync(recordsPath, JSON.stringify(records));

  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);

  for (const id of ['1', '2', '3']) {
    await client.execute({
      sql: `INSERT INTO homes (home_id, operation, property_type, price_amount, price_currency, rental_unit, active, first_seen_at, last_seen_at)
        VALUES (?, 'rent', 'apartment', 1500, 'PEN', 'whole_home', 1, ?, ?)`,
      args: [`h${id}`, DAY1.toISOString(), DAY1.toISOString()],
    });
    await client.execute({
      sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)`,
      args: [DOMAIN, id, `h${id}`, `http://roomver.com/aquilerhabitaciones/${id}`, DAY1.toISOString(), DAY1.toISOString()],
    });
    await client.execute({
      sql: `INSERT INTO advert_pages (domain, advert_id, card_hash, card_version, due_at, tries)
        VALUES (?, ?, 'h', 1, ?, 0)`,
      args: [DOMAIN, id, new Date(DAY1.getTime() + Number(id) * 1000).toISOString()],
    });
  }

  const store = new TursoAdvertPageStore(client);
  const events: string[] = [];
  const posted: { url: string; advertId: string }[] = [];
  let now = DAY1;
  let full = false;
  t.mock.method(console, 'log', () => {});

  const wrappedStore = {
    ensureSite: store.ensureSite.bind(store),
    site: store.site.bind(store),
    hasUnanswered: store.hasUnanswered.bind(store),
    markUnanswered: store.markUnanswered.bind(store),
    nextDue: store.nextDue.bind(store),
    recordAnswer: store.recordAnswer.bind(store),
    recordRequest: async (d: string, id: string, at: string, day: string) => {
      events.push(`record:${id}`);
      await store.recordRequest(d, id, at, day);
    },
  };

  const loop = new AdvertPageLoop(
    [PLAN],
    wrappedStore,
    { get isFull() { return full; } },
    {
      requestAdvert: async (url, _actions, advert) => {
        events.push(`post:${advert.id}`);
        posted.push({ url, advertId: advert.id });
        return null;
      },
    },
    recordsPath,
    SETTINGS,
    () => now
  );
  t.after(() => loop.stop());

  return {
    store,
    loop,
    events,
    posted,
    setNow: (next: Date) => { now = next; },
    setFull: (next: boolean) => { full = next; },
  };
}

test('G2: makes no request without a matching photo record covering the advert path', async (t) => {
  const noPhotos = await setUp(t, [
    { source: 'www.roomver.com', collect: ['/aquilerhabitaciones'], startDate: '2026-01-01', endDate: '2026-12-31' },
  ]);
  await noPhotos.loop.run();
  assert.deepEqual(noPhotos.posted, []);

  const wrongPath = await setUp(t, [
    { source: 'www.roomver.com', collect: ['/distrito'], startDate: '2026-01-01', endDate: '2026-12-31', photos: true },
  ]);
  await wrongPath.loop.run();
  assert.deepEqual(wrongPath.posted, []);

  const missingFile = await setUp(t, null);
  await missingFile.loop.run();
  assert.deepEqual(missingFile.posted, []);
});

test('G6: records before POST, rewrites canonical host, enforces unanswered, pace, daily limit, and next-day resume', async (t) => {
  const { store, loop, events, posted, setNow, setFull } = await setUp(t, [
    { source: 'www.roomver.com', collect: ['/aquilerhabitaciones'], startDate: '2026-01-01', endDate: '2026-12-31', photos: true },
  ]);
  await store.ensureSite(DOMAIN, '2026-06-01');
  await store.setSiteState(DOMAIN, 'running', null, '2026-06-01');

  setFull(true);
  await loop.run();
  assert.equal(posted.length, 0);

  setFull(false);
  setNow(new Date('2026-06-01T12:01:00.000Z'));
  await loop.run();
  assert.deepEqual(events, ['record:1', 'post:1']);
  assert.equal(posted[0].url, 'https://www.roomver.com/aquilerhabitaciones/1');

  setNow(new Date('2026-06-01T12:03:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 1);

  await store.recordAnswer(DOMAIN, '1', {
    answeredAt: '2026-06-01T12:01:10.000Z',
    readAt: '2026-06-01T12:01:10.000Z',
    problem: null,
    photos: 4,
    retryAt: null,
    maxTries: 3,
  });

  setNow(new Date('2026-06-01T12:01:30.000Z'));
  await loop.run();
  assert.equal(posted.length, 1);

  setNow(new Date('2026-06-01T12:02:30.000Z'));
  await loop.run();
  assert.equal(posted.length, 2);
  assert.equal(posted[1].advertId, '2');

  await store.recordAnswer(DOMAIN, '2', {
    answeredAt: '2026-06-01T12:02:40.000Z',
    readAt: '2026-06-01T12:02:40.000Z',
    problem: null,
    photos: 3,
    retryAt: null,
    maxTries: 3,
  });

  setNow(new Date('2026-06-01T12:05:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 2);

  setNow(new Date('2026-06-02T00:05:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 3);
  assert.equal(posted[2].advertId, '3');
});

test('G6: an unanswered page after 1 hour makes the site wait until the next UTC day', async (t) => {
  const { store, loop, posted, setNow } = await setUp(t, [
    { source: 'www.roomver.com', collect: ['/aquilerhabitaciones'], startDate: '2026-01-01', endDate: '2026-12-31', photos: true },
  ]);
  await store.ensureSite(DOMAIN, '2026-06-01');
  await store.setSiteState(DOMAIN, 'running', null, '2026-06-01');

  setNow(new Date('2026-06-01T12:01:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 1);

  setNow(new Date('2026-06-01T13:02:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 1);
  assert.equal((await store.site(DOMAIN))?.waitUntil, '2026-06-02T00:00:00.000Z');

  setNow(new Date('2026-06-01T23:59:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 1);

  setNow(new Date('2026-06-02T00:01:00.000Z'));
  await loop.run();
  assert.equal(posted.length, 2);
});

test('a Turso error when recording a refusal is not swallowed or retried as request_failed', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'advert-loop-err-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const recordsPath = join(folder, 'permissions.json');
  writeFileSync(
    recordsPath,
    JSON.stringify([
      { source: 'www.roomver.com', collect: ['/aquilerhabitaciones'], startDate: '2026-01-01', endDate: '2026-12-31', photos: true },
    ])
  );
  let answerCalls = 0;
  const logs: string[] = [];
  t.mock.method(console, 'log', (line: unknown) => { logs.push(String(line)); });
  t.mock.method(console, 'error', () => {});

  const loop = new AdvertPageLoop(
    [PLAN],
    {
      ensureSite: async () => ({
        domain: DOMAIN, state: 'running', reason: null, day: '2026-06-01',
        opened: 0, openedInBatch: 0, lastRequestedAt: null, waitUntil: null,
      }),
      site: async () => null,
      hasUnanswered: async () => false,
      markUnanswered: async () => 0,
      nextDue: async () => ({ advertId: '1', url: 'https://www.roomver.com/aquilerhabitaciones/1' }),
      recordRequest: async () => {},
      recordAnswer: async () => {
        answerCalls++;
        throw new Error('turso unavailable');
      },
    },
    { isFull: false },
    { requestAdvert: async () => 'forbidden' },
    recordsPath,
    SETTINGS,
    () => DAY1
  );
  t.after(() => loop.stop());

  await assert.rejects(loop.run(), /turso unavailable/);

  assert.equal(answerCalls, 1);
  assert.equal(logs.some((line) => line.includes('request_failed')), false);
});
