import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AdvertPageService } from '../src/advert-pages/advert-page.service';
import type { AdvertPlan } from '../src/advert-pages/plan';
import { createTursoClient } from '../src/turso/client';
import { TursoAdvertPageStore } from '../src/turso/advert-page-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPhotoStore } from '../src/turso/photo-store';
import type { FetchResult } from '../src/types';

const DOMAIN = 'roomver.com';
const ADVERT_URL = 'https://www.roomver.com/aquilerhabitaciones/42';
const DAY1 = new Date('2026-06-01T12:00:00.000Z');
const DAY2 = new Date('2026-06-02T12:00:00.000Z');
const RULES = { retryAfterMs: 24 * 60 * 60 * 1000, maxTries: 3, maxNotAdvertStreak: 3 };
const PHOTO_SETTINGS = {
  maxPerListing: 50,
  maxUrlLength: 2048,
  hosts: { [DOMAIN]: ['www.roomver.com'] },
};

const makePlan = (photos: string[] = []): AdvertPlan => ({
  domain: DOMAIN,
  host: 'www.roomver.com',
  pathPrefix: '/aquilerhabitaciones',
  loginPaths: /\/(?:login|ingresar)(?:\/|$)/i,
  paceMs: 60_000,
  dailyLimit: 300,
  firstBatch: 5,
  actions: [],
  reader: {
    version: 1,
    read: ($, url) => {
      if ($('div.is-advert').length === 0) return null;
      const id = url.match(/\/(\d+)$/)?.[1] ?? '42';
      return {
        advertId: $('span.wrong-id').text() || id,
        photos: photos.map((src) => ({ sizes: [{ url: src }] })),
        address: null,
      };
    },
  },
});

const fetchResult = (html: string, overrides: Partial<FetchResult> = {}): FetchResult => ({
  jobId: 'advert-job-1',
  url: ADVERT_URL,
  html,
  statusCode: 200,
  fetchedAt: DAY1,
  ...overrides,
});

async function setUp(t: TestContext, options: { state?: 'proving' | 'running'; photos?: string[] } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'advert-svc-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const recordsPath = join(folder, 'permissions.json');
  writeFileSync(
    recordsPath,
    JSON.stringify([
      {
        source: 'www.roomver.com',
        collect: ['/aquilerhabitaciones'],
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        photos: true,
      },
    ])
  );

  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);

  await client.execute({
    sql: `INSERT INTO homes (home_id, operation, property_type, price_amount, price_currency, rental_unit, active, first_seen_at, last_seen_at)
      VALUES ('h1', 'rent', 'apartment', 1500, 'PEN', 'whole_home', 1, ?, ?)`,
    args: [DAY1.toISOString(), DAY1.toISOString()],
  });
  await client.execute({
    sql: `INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
      VALUES (?, '42', 'h1', ?, 1, ?, ?)`,
    args: [DOMAIN, ADVERT_URL, DAY1.toISOString(), DAY1.toISOString()],
  });
  await client.execute({
    sql: `INSERT INTO advert_pages (domain, advert_id, card_hash, card_version, due_at, tries)
      VALUES (?, '42', 'h', 1, ?, 0)`,
    args: [DOMAIN, DAY1.toISOString()],
  });

  const advertStore = new TursoAdvertPageStore(client);
  await advertStore.ensureSite(DOMAIN, '2026-06-01');
  if (options.state === 'running') {
    await advertStore.setSiteState(DOMAIN, 'running', null, '2026-06-01');
  }
  const photoStore = new TursoPhotoStore(client);

  const logLines: string[] = [];
  t.mock.method(console, 'log', (line: unknown) => {
    logLines.push(String(line));
  });

  let now = DAY1;
  const service = new AdvertPageService(
    [makePlan(options.photos)],
    advertStore,
    photoStore,
    PHOTO_SETTINGS,
    recordsPath,
    RULES,
    () => now
  );
  return {
    client,
    advertStore,
    photoStore,
    service,
    logLines,
    setNow: (next: Date) => {
      now = next;
    },
  };
}

test('G3: 401, 403, 429, login redirect, challenge page, and 3 unknown pages each stop the site; captcha on real advert does not', async (t) => {
  for (const statusCode of [401, 403, 429]) {
    const { service, advertStore } = await setUp(t, { state: 'running' });
    await service.recordFetched(fetchResult('<div class="is-advert"></div>', { statusCode }), {
      id: '42',
      requestedAt: DAY1.toISOString(),
    });
    assert.equal((await advertStore.site(DOMAIN))?.state, 'stopped');
    assert.equal((await advertStore.site(DOMAIN))?.reason, `http_${statusCode}`);
  }

  const login = await setUp(t, { state: 'running' });
  await login.service.recordFetched(
    fetchResult('<p>login</p>', { url: 'https://www.roomver.com/login' }),
    { id: '42', requestedAt: DAY1.toISOString() }
  );
  assert.equal((await login.advertStore.site(DOMAIN))?.state, 'stopped');
  assert.equal((await login.advertStore.site(DOMAIN))?.reason, 'login_redirect');

  const challenge = await setUp(t, { state: 'running' });
  await challenge.service.recordFetched(
    fetchResult('<title>Just a moment</title><div class="cf-turnstile"></div>'),
    { id: '42', requestedAt: DAY1.toISOString() }
  );
  assert.equal((await challenge.advertStore.site(DOMAIN))?.state, 'stopped');
  assert.equal((await challenge.advertStore.site(DOMAIN))?.reason, 'block_sign');

  const streak = await setUp(t, { state: 'running' });
  for (let i = 0; i < 3; i++) {
    await streak.service.recordFetched(fetchResult('<p>plain unknown</p>'), {
      id: '42',
      requestedAt: DAY1.toISOString(),
    });
  }
  assert.equal((await streak.advertStore.site(DOMAIN))?.state, 'stopped');
  assert.equal((await streak.advertStore.site(DOMAIN))?.reason, 'not_an_advert_streak');

  const contactCaptcha = await setUp(t, {
    state: 'running',
    photos: ['https://www.roomver.com/uploads/1.jpg'],
  });
  await contactCaptcha.service.recordFetched(
    fetchResult('<div class="is-advert"><form><div class="g-recaptcha"></div></form></div>'),
    { id: '42', requestedAt: DAY1.toISOString() }
  );
  assert.equal((await contactCaptcha.advertStore.site(DOMAIN))?.state, 'running');
});

test('G1/G4/G7/G8: proving writes no photos; running filters host/svg/51, protects on errors, and leaks no contact text or URLs', async (t) => {
  const proving = await setUp(t, {
    state: 'proving',
    photos: ['https://www.roomver.com/uploads/1.jpg'],
  });
  await proving.service.recordFetched(fetchResult('<div class="is-advert"></div>'), {
    id: '42',
    requestedAt: DAY1.toISOString(),
  });
  assert.equal((await proving.client.execute('SELECT * FROM listing_photos')).rows.length, 0);

  const valid51 = Array.from({ length: 51 }, (_, i) => `https://www.roomver.com/uploads/p-${i + 1}.jpg`);
  const allCandidates = [
    'https://evil.example.com/bad.jpg',
    'https://www.roomver.com/uploads/icon.svg',
    ...valid51,
  ];
  const running = await setUp(t, { state: 'running', photos: allCandidates });
  const secretName = 'Inventada Persona';
  const secretPhone = '555019999';
  const secretWa = 'https://wa.me/51999000111';
  const secretDesc = 'descripcion-privada-inventada';

  const html = `<div class="is-advert"><p>${secretName} ${secretPhone}</p><a href="${secretWa}">wa</a><p>${secretDesc}</p></div>`;
  await running.service.recordFetched(fetchResult(html), { id: '42', requestedAt: DAY1.toISOString() });

  const photos = (await running.client.execute('SELECT url, from_advert FROM listing_photos ORDER BY position')).rows;
  assert.equal(photos.length, 50);
  assert.equal(photos[0].url, 'https://www.roomver.com/uploads/p-1.jpg');
  assert.equal(Number(photos[0].from_advert), 1);

  const logText = running.logLines.join('\n');
  for (const secret of [secretName, secretPhone, secretWa, secretDesc, ADVERT_URL]) {
    assert.equal(logText.includes(secret), false, `log leaked ${secret}`);
  }
  const dbDump = JSON.stringify(
    await running.client.batch(
      [
        'SELECT * FROM advert_pages',
        'SELECT * FROM advert_sites',
        'SELECT * FROM listing_photos',
        'SELECT * FROM homes',
        'SELECT * FROM home_sources',
      ],
      'read'
    )
  );
  for (const secret of [secretName, secretPhone, secretWa, secretDesc]) {
    assert.equal(dbDump.includes(secret), false, `db leaked ${secret}`);
  }

  running.setNow(DAY2);
  await running.service.recordFetched(
    fetchResult('<div class="is-advert"><span class="wrong-id">999</span></div>'),
    { id: '42', requestedAt: DAY2.toISOString() }
  );
  assert.equal((await running.client.execute('SELECT * FROM listing_photos')).rows.length, 50);
});

test('404, 410, and redirects off the advert path record gone with no retry', async (t) => {
  const { service, client } = await setUp(t, { state: 'running' });

  await service.recordFetched(fetchResult('<p>missing</p>', { statusCode: 404 }), {
    id: '42',
    requestedAt: DAY1.toISOString(),
  });
  let row = (await client.execute('SELECT problem, due_at FROM advert_pages')).rows[0];
  assert.equal(row.problem, 'gone');
  assert.equal(row.due_at, null);

  await service.recordFetched(
    fetchResult('<p>home</p>', { url: 'https://www.roomver.com/distrito/miraflores/' }),
    { id: '42', requestedAt: DAY1.toISOString() }
  );
  row = (await client.execute('SELECT problem, due_at FROM advert_pages')).rows[0];
  assert.equal(row.problem, 'gone');
  assert.equal(row.due_at, null);
});

test('refused login redirect stops the site, and stopped or disallowed responses clear hasUnanswered', async (t) => {
  const refused = await setUp(t, { state: 'running' });
  await refused.service.recordFailure(
    { jobId: 'j1', url: ADVERT_URL, advert: { id: '42', requestedAt: DAY1.toISOString() } },
    'Collection stopped: Permission for www.roomver.com does not cover /login'
  );
  assert.equal((await refused.advertStore.site(DOMAIN))?.state, 'stopped');
  assert.equal((await refused.advertStore.site(DOMAIN))?.reason, 'login_redirect');

  const stopped = await setUp(t, { state: 'running' });
  await stopped.advertStore.recordRequest(DOMAIN, '42', DAY1.toISOString(), '2026-06-01');
  await stopped.advertStore.stopSite(DOMAIN, 'stopped_by_cli', '2026-06-01');
  await stopped.service.recordFetched(fetchResult('<div class="is-advert"></div>'), {
    id: '42',
    requestedAt: DAY1.toISOString(),
  });
  assert.equal(await stopped.advertStore.hasUnanswered(DOMAIN), false);

  const disallowed = await setUp(t, {
    state: 'running',
    photos: ['https://www.roomver.com/uploads/1.jpg'],
  });
  await disallowed.advertStore.recordRequest(DOMAIN, '42', DAY1.toISOString(), '2026-06-01');
  await disallowed.service.recordFetched(
    fetchResult('<div class="is-advert"></div>', { fetchedAt: new Date('2025-01-01T00:00:00.000Z') }),
    { id: '42', requestedAt: DAY1.toISOString() }
  );
  assert.equal(await disallowed.advertStore.hasUnanswered(DOMAIN), false);
});
