import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCoordinateSurvey, formatCoordinateSurvey, type SurveySite } from '../src/services/coordinate-survey';

const SITE: SurveySite = {
  cardSelector: 'article',
  advertIds: (card) => [card.attr('data-id'), card.find('a').attr('href')],
};
const NORTH = { lat: -5.1111111, lng: -80.2222222 };
const SOUTH = { lat: -15.3333333, lng: -70.4444444 };

const card = (id: number, attributes = '') => `<article data-id="${id}"><a href="/aviso/falso-${id}">Aviso</a><i ${attributes}></i></article>`;
const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const script = (data: unknown) => `<script>window.state = ${JSON.stringify(data)};</script>`;
const surveyOf = (...pages: string[]) => {
  const survey = createCoordinateSurvey(SITE);
  for (const page of pages) survey.addPage(page);
  return survey.report();
};

test('ties structured data to the listed adverts by id or link, and counts those that share a pair', () => {
  const report = surveyOf(
    card(101) + card(102) + card(103) + card(104) +
      jsonLd({ list: [
        { url: 'https://site.example/aviso/falso-101?x=1', geo: { latitude: NORTH.lat, longitude: NORTH.lng } },
        { url: '/aviso/falso-102/', geo: { latitude: NORTH.lat, longitude: NORTH.lng } },
        { url: '/aviso/falso-103', geo: { latitude: SOUTH.lat, longitude: SOUTH.lng } },
      ] }) +
      script({ posts: [{ postId: '101', location: { point: NORTH } }] }),
  );

  assert.equal(report.adverts, 4);
  assert.equal(report.advertsWithCoordinates, 3);
  assert.deepEqual(report.advertPlaces, [
    { place: 'JSON-LD list.geo.latitude/longitude', stated: 3, sharingPair: 2, largestGroup: 2 },
    { place: 'script posts.location.point.lat/lng', stated: 1, sharingPair: 0, largestGroup: 1 },
  ]);
  assert.deepEqual(report.otherPlaces, []);
});

test('an advert stored on two pages counts once and does not share with itself', () => {
  const page = card(101, `data-lat="${NORTH.lat}" data-lng="${NORTH.lng}"`);
  const report = surveyOf(page, page);

  assert.equal(report.pages, 2);
  assert.equal(report.adverts, 1);
  assert.deepEqual(report.advertPlaces, [{ place: 'i data-lat/data-lng', stated: 1, sharingPair: 0, largestGroup: 1 }]);
});

test('reads microdata and map links inside a card', () => {
  const report = surveyOf(`
    <article data-id="101"><p><meta itemprop="latitude" content="${NORTH.lat}"><meta itemprop="longitude" content="${NORTH.lng}"></p></article>
    <article data-id="102"><a class="map" href="https://maps.example/?q=${SOUTH.lat},${SOUTH.lng}">Mapa</a></article>`);

  assert.deepEqual(report.advertPlaces.map(({ place }) => place), ['a.map href', 'p latitude/longitude']);
  assert.equal(report.advertsWithCoordinates, 2);
});

test('the map centre and data without a card are kept apart from the adverts', () => {
  const report = surveyOf(card(101) + script({ map: { center: NORTH } }) + `<div class="map" data-center="${SOUTH.lat},${SOUTH.lng}"></div>`);

  assert.equal(report.advertsWithCoordinates, 0);
  assert.deepEqual(report.advertPlaces, []);
  assert.deepEqual(report.otherPlaces.map(({ place }) => place), ['html > body > div.map data-center', 'script map.center.lat/lng']);
});

test('an advert with empty or half coordinates is counted as unusable', () => {
  const report = surveyOf(card(101) + card(102, 'data-lat="" data-lng=""') + script([{ id: 101, lat: NORTH.lat }]));

  assert.equal(report.advertsWithCoordinates, 0);
  assert.equal(report.advertsWithUnusable, 2);
});

test('counts the marks of adverts with coordinates, and the pages that say approximate', () => {
  const report = surveyOf(
    card(101) + card(102, `data-lat="${SOUTH.lat}" data-lng="${SOUTH.lng}" data-approximate="true"`) + card(103) +
      script([
        { id: 101, location: { address: { visibility: 'EXACT' }, geo: NORTH } },
        { id: 103, location: { address: { visibility: 'EXACT' } } },
      ]) +
      '<p>La ubicación es aproximada</p>',
    card(104) + script([{ id: 104, accuracy: 'cerca de Calle Secreta', geo: NORTH }]),
  );

  assert.deepEqual(report.marks, [
    { mark: 'card data-approximate = true', stated: 1 },
    { mark: 'script accuracy = (other)', stated: 1 },
    { mark: 'script location.address.visibility = EXACT', stated: 1 },
  ]);
  assert.equal(report.pagesSayingApproximate, 1);
});

test('says when a page has coordinate-like numbers it could not read, and unreadable JSON-LD', () => {
  const unread = `<script>var point = { lat: ${NORTH.lat}, lng: ${NORTH.lng} };</script>`;
  const drawing = `<svg><path d="M${NORTH.lat} ${NORTH.lng}"/></svg>`;
  const report = surveyOf(unread, drawing, script([NORTH]), '<script type="application/ld+json">not json</script>');

  assert.equal(report.pagesWithUnreadNumbers, 1);
  assert.equal(report.unreadableJsonLd, 1);
});

test('the printed report holds no coordinates, address, link or page text', () => {
  const report = surveyOf(
    card(101, `data-lat="${NORTH.lat}" data-lng="${NORTH.lng}" class="lat-5-1111111 Secreta@x"`) +
      script({ 'Calle Secreta 9': [{ id: 101, geo: NORTH, 'exact Secreta': 'Secreta' }], 'lat-5.1111111': [NORTH] }) +
      `<div data-map="${SOUTH.lat},${SOUTH.lng}" class="p15-3333">Secreta</div>`,
  );
  const output = formatCoordinateSurvey('invented.example', report).join('\n');

  assert.match(output, /^invented\.example: 1 search pages, 1 adverts$/m);
  assert.match(output, /^Adverts that state coordinates: 1\/1$/m);
  assert.doesNotMatch(output, /secreta|falso|1111|2222|3333|4444/i);
});

test('an empty survey says none', () => {
  const output = formatCoordinateSurvey('invented.example', surveyOf('<p>nada</p>'));
  assert.equal(output.filter((line) => line === '- (none)').length, 3);
});
