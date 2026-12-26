import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SURVEY_PAGES, runPhotoSurveyCli, SURVEY_CARD_SELECTORS, type PhotoSurveyStore } from '../src/photo-survey-cli';
import type { MongoConfig } from '../src/raw-pages/client';
import { RawPageStore } from '../src/raw-pages/raw-page-store';
import { POSTING_CARD_SELECTOR } from '../src/services/real-estate-strategies/posting-card.strategy';
import { PROPERATI_CARD_SELECTOR } from '../src/services/real-estate-strategies/properati.strategy';
import { ROOMMATES_PERU_CARD_SELECTOR } from '../src/services/real-estate-strategies/roommates-peru.strategy';
import { ROOMVER_CARD_SELECTOR } from '../src/services/real-estate-strategies/roomver.strategy';
import { fakeCollection, LIMITS } from './fake-raw-pages';

const MONGO: MongoConfig = {
  ...LIMITS,
  url: 'mongodb://invented-host:27017',
  user: 'invented-user',
  password: 'invented-password',
  database: 'extracto',
  collection: 'raw_pages',
  connectTimeoutMs: 5_000,
  socketTimeoutMs: 9_000,
};

function makeFakeStore() {
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  let closed = false;
  const calls: Array<{ domain: string; limit: number }> = [];
  const wrapped: PhotoSurveyStore = {
    newest: (domain, limit) => {
      calls.push({ domain, limit });
      return store.newest(domain, limit);
    },
    close: async () => {
      closed = true;
    },
  };
  return { raw, store, wrapped, calls, isClosed: () => closed };
}

test('SURVEY_CARD_SELECTORS maps every real-estate site to its strategy card selector', () => {
  assert.deepEqual(
    [...SURVEY_CARD_SELECTORS.entries()].sort(([a], [b]) => a.localeCompare(b)),
    [
      ['adondevivir.com', POSTING_CARD_SELECTOR],
      ['nexoinmobiliario.pe', null],
      ['properati.com.pe', PROPERATI_CARD_SELECTOR],
      ['roommatesperu.com', ROOMMATES_PERU_CARD_SELECTOR],
      ['roomver.com', ROOMVER_CARD_SELECTOR],
      ['urbania.pe', POSTING_CARD_SELECTOR],
    ],
  );
});

test('bad arguments and unknown sites fail before opening MongoDB', async () => {
  let opened = false;
  const openStore = () => {
    opened = true;
    throw new Error('should not open');
  };

  await assert.rejects(runPhotoSurveyCli([], MONGO, openStore), /Usage:/);
  await assert.rejects(runPhotoSurveyCli(['--bad'], MONGO, openStore), /Unknown option: --bad/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', '--pages'], MONGO, openStore), /positive integer/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', '--pages', '0'], MONGO, openStore), /positive integer/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', '--pages', '-2'], MONGO, openStore), /positive integer/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', '--pages', '1.5'], MONGO, openStore), /positive integer/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', '--pages', 'abc'], MONGO, openStore), /positive integer/);
  await assert.rejects(runPhotoSurveyCli(['urbania.pe', 'roomver.com'], MONGO, openStore), /one site at a time/);
  await assert.rejects(runPhotoSurveyCli(['unknown.example'], MONGO, openStore), /Unknown site: unknown\.example/);
  assert.equal(opened, false);
});

test('surveys newest pages with default limit 20 and custom --pages N, skipping unreadable pages safely', async () => {
  const fake = makeFakeStore();
  await fake.store.save({
    jobId: 'job-1',
    url: 'https://urbania.pe/alquiler/page-1',
    html: '<div data-to-posting="/a/1"><img src="https://img.example/360x266/p.jpg" /></div>',
    statusCode: 200,
    fetchedAt: new Date(Date.UTC(2026, 0, 2)),
  });
  await fake.store.save({
    jobId: 'job-2',
    url: 'https://urbania.pe/alquiler/page-2',
    html: '<div data-to-posting="/a/2"><img src="https://img.example/360x266/q.jpg" /></div>',
    statusCode: 200,
    fetchedAt: new Date(Date.UTC(2026, 0, 1)),
  });
  await fake.raw.pages.updateOne({ _id: 'job-2' }, { $set: { content: undefined, reason: 'secret-reason-987654' } });

  const lines: string[] = [];
  await runPhotoSurveyCli(['Urbania.pe'], MONGO, () => fake.wrapped, (line) => lines.push(line));
  assert.deepEqual(fake.calls, [{ domain: 'urbania.pe', limit: DEFAULT_SURVEY_PAGES }]);
  assert.equal(DEFAULT_SURVEY_PAGES, 20);
  assert.equal(fake.isClosed(), true);
  assert.equal(lines[0], 'urbania.pe: 1 pages, 1 cards');
  assert.equal(lines.at(-1), 'Skipped 1 unreadable pages.');
  assert.equal(lines.join('\n').includes('secret-reason-987654'), false);

  lines.length = 0;
  await runPhotoSurveyCli(['urbania.pe', '--pages', '5'], MONGO, () => fake.wrapped, (line) => lines.push(line));
  assert.deepEqual(fake.calls.at(-1), { domain: 'urbania.pe', limit: 5 });
});

test('closes store when reading MongoDB fails', async () => {
  let closed = false;
  const failing: PhotoSurveyStore = {
    newest: async () => {
      throw new Error('Raw page list newest failed: MongoServerError NetworkTimeout');
    },
    close: async () => {
      closed = true;
    },
  };

  await assert.rejects(runPhotoSurveyCli(['urbania.pe'], MONGO, () => failing, () => {}), /list newest failed/);
  assert.equal(closed, true);
});
