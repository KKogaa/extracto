import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { RoommatesPeruStrategy } from '../src/services/real-estate-strategies/roommates-peru.strategy';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'roommates-peru-listing.html'), 'utf-8');
const BASE = 'https://roommatesperu.com/habitacion';
const LINK = `${BASE}/valle-inventado-ab12`;
const SEARCH_PAGE = readFileSync(join(__dirname, 'fixtures', 'roommates-peru-search.html'), 'utf-8');
const SEARCH = 'https://roommatesperu.com/buscar';
const ADVERTISER = /ficticia|900 ?000 ?000|wa\.me|whatsapp|example\.com|perfil|fotos|\.jpg/i;
const extract = (html = PAGE, url = LINK) => new RealEstateExtractorService().extractListings(html, url);
const page = (category: string, rest = '<p>Precio: S/ 700</p>') => `<p>Categoría: ${category}</p>${rest}`;
const read = (html: string, url?: string) => extract(html, url).listings[0];

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  mock.method(console, 'log', (...args: unknown[]) => logged.push(args.join(' ')));
  mock.method(console, 'error', (...args: unknown[]) => logged.push(args.join(' ')));
});

test('reads every fact the page labels', () => {
  const { listings, rejections } = extract(PAGE, `${LINK}?origen=inventado`);

  assert.deepEqual(rejections, []);
  assert.deepEqual(listings, [
    {
      listingId: 'ab12',
      domain: 'roommatesperu.com',
      url: LINK,
      operation: 'rent',
      propertyType: 'other',
      price: { amount: 650, currency: 'PEN', usdAmount: null },
      maintenance: 'included',
      areaM2: 12,
      builtAreaM2: null,
      ageYears: null,
      saleCondition: null,
      bedrooms: null,
      bathrooms: null,
      district: 'Valle Inventado',
      balcony: false,
      parking: true,
      petsAllowed: false,
      furnished: true,
      fridge: null,
      washingMachine: null,
      publishedAt: '2026-03-04',
      rentalUnit: 'private_room',
      roommateOption: true,
      rentalEvidence: { source: 'category', value: 'habitacion' },
      bathroomType: 'private',
      maxOccupants: 4,
      currentHousemates: 2,
      tenantPreference: 'solo mujeres',
      billsIncluded: 'all',
      billsCovered: null,
      billsCoveredBy: null,
      minimumStayMonths: 6,
      visitorsAllowed: true,
      smokingAllowed: false,
      sharedAreas: ['kitchen', 'living_room', 'laundry'],
      address: null,
      addressKey: null,
    },
  ]);
});

test('takes the kind of home from the category', () => {
  const kindOf = (category: string) => {
    const { rentalUnit, roommateOption, rentalEvidence, bedrooms } = read(page(category));
    return [rentalUnit, roommateOption, rentalEvidence?.value, bedrooms];
  };

  assert.deepEqual(kindOf('Habitación compartida'), ['shared_room', true, 'habitacion compartida', null]);
  assert.deepEqual(kindOf('Monoambiente'), ['whole_home', false, 'monoambiente', 0]);
  assert.deepEqual(kindOf('Minidepa'), ['whole_home', false, 'minidepa', null]);
  assert.deepEqual(kindOf('Local comercial'), ['unknown', null, undefined, null]);
});

test('does not guess the kind from words when there is no category', () => {
  const listing = read('<p>Precio: S/ 700</p><p>Detalle: alquilo habitación</p>');

  assert.deepEqual([listing.rentalUnit, listing.roommateOption], ['unknown', null]);
});

test('takes the district from the link when the page shows none', () => {
  const link = 'https://roommatesperu.com/habitacion/san-juan-de-ficticio-99';

  assert.equal(read(page('Habitación'), link).district, 'San Juan de Ficticio');
  assert.equal(read(page('Habitación'), link).listingId, '99');
});

test('reads every card of a list page, leaving unstated facts unknown', () => {
  const { listings, rejections, metadata } = extract(SEARCH_PAGE, SEARCH);

  assert.deepEqual(rejections, []);
  assert.equal(metadata.errors, undefined);
  assert.deepEqual(
    listings.map((listing) => [
      listing.listingId,
      listing.url,
      listing.price?.amount ?? null,
      listing.district,
      listing.bathroomType,
      listing.rentalUnit,
      listing.roommateOption,
      listing.bedrooms,
    ]),
    [
      ['ab12', `${BASE}/valle-inventado-ab12`, 900, 'Valle Inventado', 'shared', 'private_room', true, null],
      ['cd34', `${BASE}/cercado-de-ficcion-cd34`, 1250, 'Cercado de Ficción', 'private', 'whole_home', false, 0],
      ['ef56', `${BASE}/villa-supuesta-del-norte-ef56`, 780, 'Villa Supuesta', 'private', 'whole_home', false, null],
      ['gh78', `${BASE}/loma-imaginaria-gh78`, 650, 'Loma Imaginaria', null, 'unknown', null, null],
      ['ij90', `${BASE}/puerto-ficticio-ij90`, null, 'Puerto Ficticio', 'shared', 'private_room', true, null],
    ],
  );
  const [first] = listings;
  assert.deepEqual(
    [first.price?.currency, first.areaM2, first.furnished, first.publishedAt, first.addressKey],
    ['PEN', null, null, null, null],
  );
});

test('reads the utilities that a card includes, and nothing when it shows none', () => {
  const bills = (...chips: string[]) => {
    const spans = chips.map((chip) => `<span>${chip}</span>`).join('');
    const card = `<a class="card" href="/habitacion/valle-inventado-ab12"><div class="bd"><div>${spans}</div></div></a>`;
    const { billsIncluded, billsCovered, billsCoveredBy, bathroomType } = read(card, SEARCH);
    return [billsIncluded, billsCovered, billsCoveredBy, bathroomType];
  };

  assert.deepEqual(bills('Baño compartido', 'Incluye agua y luz', 'Incluye wifi'), [
    'all',
    ['electricity', 'internet', 'water'],
    'rent',
    'shared',
  ]);
  assert.deepEqual(bills('Incluye agua y luz'), ['all', ['electricity', 'water'], 'rent', null]);
  assert.deepEqual(bills('Incluye wifi'), ['some', ['internet'], 'rent', null]);
  assert.deepEqual(bills('Baño compartido'), [null, null, null, 'shared']);
});

test('reads a listing once when two cards link to it, on the home page too', () => {
  const card = '<a class="card" href="/habitacion/valle-inventado-ab12"><div class="bd"></div></a>';

  const { listings } = extract(card + card, 'https://roommatesperu.com/');

  assert.deepEqual(listings.map(({ listingId, district }) => [listingId, district]), [['ab12', 'Valle Inventado']]);
});

test('says when the page counts more listings than were read', () => {
  const { listings, metadata } = extract(SEARCH_PAGE.replace('5 anuncios', '7 anuncios'), SEARCH);

  assert.equal(listings.length, 5);
  assert.deepEqual(metadata.errors, ['the page counts 7 listings and 5 were read']);
});

test('reads no listing on any other path', () => {
  const paths = ['', '/publicar', '/mi-cuenta', '/habitacion', '/habitacion/valle-inventado-ab12/disponible'];

  const listings = paths.flatMap((path) => extract(PAGE, `https://roommatesperu.com${path}`).listings);

  assert.deepEqual(listings, []);
});

test('ends a page that was not rendered as needs_review', async () => {
  const outcomes = new JobOutcomeService(
    {
      saveProducts: async () => assert.fail('not a product page'),
      correctProducts: async () => assert.fail('not a product page'),
    },
    {
      saveListings: async () => assert.fail('nothing to store'),
      correctListings: async () => assert.fail('nothing to store'),
    },
    {
      recordPage: async () => assert.fail('not part of a collection'),
      closeUnaccepted: async () => assert.fail('not part of a collection'),
    },
    { request: async () => assert.fail('no next page') },
    { saveFetched: async () => {}, saveReprocessed: async () => {} },
    { saveProjects: async () => assert.fail('not a project page') },
    { saveFetched: async () => assert.fail('no projects'), saveReprocessed: async () => assert.fail('no projects') },
  );

  await outcomes.recordFetched({
    jobId: 'invented-job',
    url: LINK,
    html: '<html><body><div id="root"></div><script src="/assets/app.js"></script></body></html>',
    fetchedAt: new Date(),
  });

  const { state, reason } = JSON.parse(logged.at(-1) ?? '{}');
  assert.equal(state, 'needs_review');
  assert.match(reason, /the page was not rendered/);
});

test('keeps the advertiser out of the listing, the rejections and the log', () => {
  const unpriced = PAGE.replace('S/ 650 al mes', 'consultar').replace('12 m²', 'consultar');

  const results = [extract(PAGE), extract(unpriced)];

  assert.equal(results[1].rejections.length, 1);
  const output = [...results.map(({ listings, rejections }) => JSON.stringify([listings, rejections])), ...logged];
  assert.doesNotMatch(output.join('\n'), ADVERTISER);
});

test('the parser has a version', () => {
  assert.equal(new RoommatesPeruStrategy().version, 4);
});

test('takes the photos of the carousel of the card, lazy ones too, and no other picture', () => {
  const withPhotos = SEARCH_PAGE.replace(
    '<div class="bd">',
    '<div class="ph car"><div class="trk"><div class="csl"><img src="/fotos/1.jpg"></div><div class="csl"><img src="data:image/gif;base64,AA" data-src="/fotos/2.jpg"></div></div><img src="/iconos/flecha.png"></div><div class="bd"><img src="/iconos/anunciante.jpg">',
  );
  const { galleries } = extract(withPhotos, SEARCH);

  assert.deepEqual(
    galleries[0].images,
    [1, 2].map((photo) => ({ sizes: [{ url: new URL(`/fotos/${photo}.jpg`, LINK).href }] })),
  );
  assert.ok(galleries.slice(1).every(({ images }) => images.length === 0));
});
