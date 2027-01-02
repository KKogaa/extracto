import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCoordinateSurveyCli, type CoordinateSurveyStore } from '../src/coordinate-survey-cli';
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
const POINT = { lat: -5.1111111, lng: -80.2222222 };

async function survey(domain: string, pages: { url: string; html: string }[]) {
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  for (const [index, page] of pages.entries()) {
    await store.save({ jobId: `job-${index}`, ...page, statusCode: 200, fetchedAt: new Date(Date.UTC(2026, 0, 2)) });
  }
  let isClosed = false;
  const readOnly: CoordinateSurveyStore = {
    newest: (site, limit) => store.newest(site, limit),
    close: async () => {
      isClosed = true;
    },
  };
  const lines: string[] = [];
  await runCoordinateSurveyCli([domain], MONGO, () => readOnly, (line) => lines.push(line));
  assert.equal(isClosed, true);
  return lines;
}

test('bad arguments and other sites fail before opening MongoDB', async () => {
  const open = () => {
    throw new Error('should not open');
  };
  await assert.rejects(runCoordinateSurveyCli([], MONGO, open), /Usage: node dist\/coordinate-survey-cli\.js/);
  await assert.rejects(runCoordinateSurveyCli(['nexoinmobiliario.pe'], MONGO, open), /Unknown site/);
});

const SEARCH_PAGES = [
  {
    domain: 'urbania.pe',
    url: 'https://urbania.pe/buscar/inventado',
    card: '<div data-id="900000001" data-to-posting="/inmueble/falso-900000001"></div>',
    data: { url: 'https://urbania.pe/otra-ruta/falso-900000001' },
  },
  {
    domain: 'adondevivir.com',
    url: 'https://www.adondevivir.com/inventado.html',
    card: '<div data-id="900000002" data-to-posting="/propiedades/falso-900000002.html"></div>',
    data: { url: '/propiedades/falso-900000002.html' },
  },
  {
    domain: 'properati.com.pe',
    url: 'https://www.properati.com.pe/s/inventado/alquiler',
    card: '<article class="snippet" data-idanuncio="inv-1" data-url="/detalle/falso-1"></article>',
    data: { idanuncio: 'inv-1' },
  },
  {
    domain: 'roomver.com',
    url: 'https://www.roomver.com/distrito/inventado/',
    card:
      '<div class="property-item"><a class="homey_compare compare-1234"></a>' +
      '<h2 class="title"><a href="https://roomver.com/aquilerhabitaciones/falso/"></a></h2></div>',
    data: { id: 1234 },
  },
  {
    domain: 'roommatesperu.com',
    url: 'https://roommatesperu.com/buscar',
    card: '<a class="card" href="/habitacion/falso-x1"></a><a class="card" href="/publicar"></a>',
    data: { id: 'x1' },
  },
];

for (const { domain, url, card, data } of SEARCH_PAGES) {
  test(`ties the data of a ${domain} search page to its card`, async () => {
    const script = `<script>var adverts = ${JSON.stringify([{ ...data, ...POINT }])};</script>`;
    const lines = await survey(domain, [{ url, html: card + script }]);

    assert.equal(lines[0], `${domain}: 1 search pages, 1 adverts`);
    assert.ok(lines.includes('Adverts that state coordinates: 1/1'));
    assert.ok(lines.includes('- script lat/lng | adverts: 1 | sharing a pair: 0 | largest group: 1'));
    assert.doesNotMatch(lines.join('\n'), /falso|1111|2222/);
  });
}

test('leaves out advert pages of Roomver and RoommatesPeru', async () => {
  const pages = [
    ['roomver.com', 'https://www.roomver.com/aquilerhabitaciones/falso/'],
    ['roommatesperu.com', 'https://roommatesperu.com/habitacion/falso-x1'],
  ];
  for (const [domain, url] of pages) {
    const lines = await survey(domain, [{ url, html: `<i data-lat="${POINT.lat}" data-lng="${POINT.lng}"></i>` }]);
    assert.equal(lines[0], `${domain}: 0 search pages, 0 adverts`);
    assert.ok(lines.includes("Skipped 1 pages that aren't search pages."));
  }
});
