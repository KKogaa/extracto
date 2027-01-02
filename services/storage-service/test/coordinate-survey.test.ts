import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCoordinateSurvey, formatCoordinateSurvey, type SurveySite } from '../src/services/coordinate-survey';

const SITE: SurveySite = {
  cardSelector: 'article',
  advertIds: (card) => [card.attr('data-id'), card.find('a').attr('href')],
  idInLink: ({ pathname }) => pathname.match(/\d+$/)?.[0],
};
const NORTH = { lat: -5.1111111, lng: -80.2222222 };
const SOUTH = { lat: -15.3333333, lng: -70.4444444 };

const card = (id: number, attributes = '') =>
  `<article data-id="${id}"><a href="/aviso/falso-${id}">Aviso</a><i ${attributes}></i></article>`;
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
        { url: '/otra-ruta/falso-103', geo: { latitude: SOUTH.lat, longitude: SOUTH.lng } },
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
    <article data-id="101"><p>
      <meta itemprop="latitude" content="${NORTH.lat}">
      <meta itemprop="longitude" content="${NORTH.lng}">
    </p></article>
    <article data-id="102"><a class="map" href="https://maps.example/?q=${SOUTH.lat},${SOUTH.lng}">Mapa</a></article>`);

  assert.deepEqual(report.advertPlaces.map(({ place }) => place), ['a.map href', 'p latitude/longitude']);
  assert.equal(report.advertsWithCoordinates, 2);
});

test('the map centre and data without a card are kept apart from the adverts', () => {
  const centre = `<div class="map" data-center="${SOUTH.lat},${SOUTH.lng}"></div>`;
  const report = surveyOf(card(101) + script({ map: { center: NORTH } }) + centre);

  assert.equal(report.advertsWithCoordinates, 0);
  assert.deepEqual(report.advertPlaces, []);
  assert.deepEqual(
    report.otherPlaces.map(({ place }) => place),
    ['html > body > div.map data-center', 'script map.center.lat/lng'],
  );
});

test('an advert with empty or half coordinates is counted as unusable', () => {
  const report = surveyOf(card(101) + card(102, 'data-lat="" data-lng=""') + script([{ id: 101, lat: NORTH.lat }]));

  assert.equal(report.advertsWithCoordinates, 0);
  assert.equal(report.advertsWithUnusable, 2);
});

test('pairs of no listed advert share only with others on the same page, not with a copy of the page', () => {
  const page = script([NORTH, NORTH, SOUTH]);
  const report = surveyOf(page, page);

  assert.deepEqual(report.otherPlaces, [{ place: 'script lat/lng', stated: 3, sharingPair: 2, largestGroup: 2 }]);
});

test('an id next to a list does not claim every pair in it', () => {
  const report = surveyOf(card(101) + script({ selectedId: 101, pins: [NORTH, SOUTH] }));

  assert.equal(report.advertsWithCoordinates, 0);
  assert.equal(report.otherPlaces[0].stated, 2);
});

test('values without a usable pair that no listed advert claims are counted', () => {
  const report = surveyOf(card(101) + script([{ id: 999, lat: null, lng: null }]));

  assert.equal(report.advertsWithUnusable, 0);
  assert.equal(report.untiedUnusable, 1);
});

test('counts the marks of adverts, also when they are apart from the pair', () => {
  const report = surveyOf(
    card(101) +
      card(102, 'data-approximate="true"') +
      jsonLd([{ url: '/aviso/falso-101', geo: NORTH }]) +
      script([
        { id: 101, address: { visibility: 'APPROXIMATE' } },
        { id: 102, address: { visibility: 'APPROXIMATE' } },
        { id: 999, address: { visibility: 'cerca de Calle Secreta' } },
      ]),
  );

  assert.deepEqual(report.marks, [
    { mark: 'i data-approximate = true', adverts: 1, withCoordinates: 0, untied: 0 },
    { mark: 'script address.visibility = (other)', adverts: 0, withCoordinates: 0, untied: 1 },
    { mark: 'script address.visibility = APPROXIMATE', adverts: 2, withCoordinates: 1, untied: 0 },
  ]);
});

test('counts the pages whose text says the location is approximate', () => {
  const report = surveyOf('<p>La ubicación es aproximada</p>', '<p>Ubicación exacta</p>');
  assert.equal(report.pagesSayingApproximate, 1);
});

test('says when a page has coordinate-like numbers it could not read, and unreadable JSON-LD', () => {
  const unread = '<script>var point = { lat: -5.111, lng: -80.222 };</script>';
  const drawing = `<svg><path d="M${NORTH.lat} ${NORTH.lng}"/></svg>`;
  const report = surveyOf(unread, drawing, script([NORTH]), '<script type="application/ld+json">not json</script>');

  assert.equal(report.pagesWithUnreadNumbers, 1);
  assert.equal(report.unreadableJsonLd, 1);
});

test('the printed report holds no coordinates, address, link or page text', () => {
  const report = surveyOf(
    card(101, `data-lat="${NORTH.lat}" data-lng="${NORTH.lng}" class="address-calle-secreta-1111 x1111"`) +
      script({ 'Calle Secreta 9': [{ id: 101, geo: NORTH, exact_secreta: 'Secreta' }], calle_secreta: [NORTH] }) +
      script({ zones: { secreta: NORTH, calleSecreta: SOUTH }, pins: { abqk: { visibility: 'Secreta' } } }) +
      `<div data-map="${SOUTH.lat},${SOUTH.lng}" class="secreta-3333" data-test="secreta">Secreta</div>`,
  );
  const output = formatCoordinateSurvey('invented.example', report).join('\n');

  assert.match(output, /^invented\.example: 1 search pages, 1 adverts$/m);
  assert.match(output, /^Adverts that state coordinates: 1\/1$/m);
  assert.match(output, /^- i\.address-\?-\?-N\.\?N data-lat\/data-lng \| adverts: 1 /m);
  assert.doesNotMatch(output, /calle|secreta|falso|abqk|1111|2222|3333|4444/i);
});

test('an empty survey says none', () => {
  const output = formatCoordinateSurvey('invented.example', surveyOf('<p>nada</p>'));
  assert.equal(output.filter((line) => line === '- (none)').length, 3);
});
