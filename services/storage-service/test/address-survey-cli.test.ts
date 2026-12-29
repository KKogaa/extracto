import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAddressSurveyCli, type AddressSurveyStore } from '../src/address-survey-cli';
import type { MongoConfig } from '../src/raw-pages/client';
import { RawPageStore } from '../src/raw-pages/raw-page-store';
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

async function storeWith(pages: { url: string; html: string }[]) {
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  for (const [index, page] of pages.entries()) {
    await store.save({ jobId: `job-${index}`, ...page, statusCode: 200, fetchedAt: new Date(Date.UTC(2026, 0, 2)) });
  }
  let closed = false;
  const wrapped: AddressSurveyStore = {
    newest: (domain, limit) => store.newest(domain, limit),
    close: async () => {
      closed = true;
    },
  };
  return { open: () => wrapped, isClosed: () => closed };
}

test('bad arguments and other sites fail before opening MongoDB', async () => {
  const open = () => {
    throw new Error('should not open');
  };
  for (const args of [[], ['--pages'], ['properati.com.pe', '--pages'], ['properati.com.pe', '--pages', '0'],
    ['properati.com.pe', '--all'], ['properati.com.pe', 'roommatesperu.com']]) {
    await assert.rejects(runAddressSurveyCli(args, MONGO, open), /Usage:/, args.join(' '));
  }
  await assert.rejects(runAddressSurveyCli(['urbania.pe'], MONGO, open), /Unknown site: urbania\.pe/);
});

test('surveys only search pages and never prints their text', async () => {
  const card = '<a class="card" href="/habitacion/falso-x1"><span class="ttl">Habitación en Av. Secreta 9</span></a>';
  const fake = await storeWith([
    { url: 'https://roommatesperu.com/buscar', html: card },
    { url: 'https://roommatesperu.com/habitacion/falso-x1', html: card },
  ]);
  const lines: string[] = [];

  await runAddressSurveyCli(['roommatesperu.com', '--pages', '5'], MONGO, fake.open, (line) => lines.push(line));

  assert.equal(lines[0], 'roommatesperu.com: 1 search pages, 1 cards');
  assert.ok(lines.includes('- span.ttl | cards: 1/1'));
  assert.ok(lines.includes("Skipped 1 pages that aren't search pages."));
  assert.doesNotMatch(lines.join('\n'), /secreta|falso/i);
  assert.equal(fake.isClosed(), true);
});

test('counts Properati cards', async () => {
  const fake = await storeWith([
    {
      url: 'https://www.properati.com.pe/s/invented',
      html: '<article class="snippet"><div data-test="snippet__location">Jr. Falso 1</div></article>',
    },
  ]);
  const lines: string[] = [];

  await runAddressSurveyCli(['properati.com.pe'], MONGO, fake.open, (line) => lines.push(line));

  assert.ok(lines.includes('Cards with street-like text: 1/1'));
});
