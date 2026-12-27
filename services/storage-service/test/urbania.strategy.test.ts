import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { PostingCardStrategy } from '../src/services/real-estate-strategies/posting-card.strategy';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf-8');
const search = (slug: string) => `https://urbania.pe/buscar/${slug}-en-valle-inventado--ciudad-ficticia--ciudad-ficticia`;
const RENTALS = search('alquiler-de-departamentos');
const extract = (html: string, url = RENTALS) => new RealEstateExtractorService().extractListings(html, url);

interface CardText {
  attributes?: string;
  price?: string;
  maintenance?: string;
  location?: string;
  features?: string[];
}

const card = ({
  attributes = 'data-id="900000009" data-to-posting="/inmueble/invented-900000009"',
  price = 'S/ 1,500',
  maintenance = '',
  location = 'Valle Inventado',
  features = [],
}: CardText) => `<div ${attributes}>
  <div data-qa="POSTING_CARD_PRICE">${price}</div>
  <div data-qa="expensas">${maintenance}</div>
  <div data-qa="POSTING_CARD_LOCATION">${location}</div>
  <div data-qa="POSTING_CARD_FEATURES">${features.map((label) => `<span>${label}</span>`).join('')}</div>
</div>`;
const read = (text: CardText, url?: string) => extract(card(text), url).listings[0];
const structured = (entity: object) =>
  `<script type="application/ld+json">${JSON.stringify({ '@type': 'RealEstateListing', mainEntity: [entity] })}</script>`;

beforeEach(() => {
  mock.method(console, 'log', () => {});
});

test('extracts every fact of the posting cards', () => {
  const { listings, rejections } = extract(fixture('property-search-cards.html'));

  const [full, sparse] = listings;
  assert.equal(listings.length, 2);
  assert.deepEqual(rejections, []);
  assert.equal(full.listingId, '900000001');
  assert.equal(full.domain, 'urbania.pe');
  assert.equal(full.url, 'https://urbania.pe/inmueble/invented-900000001');
  assert.equal(full.operation, 'rent');
  assert.equal(full.propertyType, 'apartment');
  assert.deepEqual(full.price, { amount: 1234, currency: 'PEN', usdAmount: 321 });
  assert.deepEqual(full.maintenance, { amount: 111, currency: 'PEN' });
  assert.equal(full.district, 'Valle Inventado');
  assert.deepEqual([full.areaM2, full.bedrooms, full.bathrooms, full.parking], [50, 2, 1, true]);
  assert.equal(full.publishedAt, '2026-03-04');
  assert.deepEqual([full.balcony, full.furnished, full.petsAllowed], [true, true, true]);
  assert.deepEqual(sparse.price, { amount: 500, currency: 'USD', usdAmount: null });
  assert.deepEqual([sparse.areaM2, sparse.bedrooms, sparse.bathrooms, sparse.parking], [null, null, null, null]);
});

test('passes the address and texts on in the candidate only', () => {
  const [candidate] = new PostingCardStrategy('Urbania', 'urbania.pe').extract(fixture('property-search-cards.html'), RENTALS);

  assert.equal(candidate.address, 'Calle Imaginaria 123');
  assert.equal(candidate.category, 'alquiler de departamentos');
  assert.equal(candidate.description, 'Departamento ficticio creado para pruebas.');
});

test('falls back to the JSON-LD block when a page has no cards', () => {
  const { listings } = extract(fixture('property-search-jsonld.html'), search('venta-de-casas'));

  assert.deepEqual(
    listings.map(({ listingId, url, operation, propertyType, price, district }) => ({
      listingId,
      url,
      operation,
      propertyType,
      price,
      district,
    })),
    [
      {
        listingId: '900000003',
        url: 'https://urbania.pe/inmueble/900000003',
        operation: 'sale',
        propertyType: 'house',
        price: { amount: 98765, currency: 'USD', usdAmount: null },
        district: 'Valle Inventado',
      },
    ],
  );
});

test("uses the listing's own district, not the search's", () => {
  const districts = [
    'Otro Distrito',
    'Zona Azul, Otro Distrito',
    'Otro Distrito, Ciudad Ficticia',
    'Zona Azul, Otro Distrito, Ciudad Ficticia, Ciudad Ficticia',
    'Otro Distrito, Lima',
    'Zona Azul, Otro Distrito, Otra Ciudad',
  ].map((location) => read({ location }).district);

  assert.deepEqual(new Set(districts), new Set(['Otro Distrito']));
  assert.equal(read({ location: 'La Punta, Callao' }).district, 'La Punta');
  assert.equal(read({ location: 'La Punta, Callao, Callao' }).district, 'La Punta');
  assert.equal(read({ location: 'Miraflores, Arequipa' }).district, 'Miraflores');
  assert.equal(read({ location: '' }).district, null);
  assert.equal(read({ location: 'Lima, Perú' }).district, null);
});

test('does not report ambientes as bedrooms', () => {
  assert.equal(read({ features: ['3 amb.'] }).bedrooms, null);
  assert.equal(read({ features: ['3 amb.', '2 dorm.'] }).bedrooms, 2);
});

test('reads a studio as 0 bedrooms', () => {
  assert.equal(read({ features: ['0 dorm.'] }).bedrooms, 0);
  assert.equal(read({ features: ['Monoambiente'] }).bedrooms, 0);
});

test('keeps total area and built area separate without swapping or falling back', () => {
  const both = read({ features: ['45 m² cub.', '60 m² tot.'] });
  assert.deepEqual([both.areaM2, both.builtAreaM2], [60, 45]);

  const builtOnly = read({ features: ['45 m² cub.'] });
  assert.deepEqual([builtOnly.areaM2, builtOnly.builtAreaM2], [null, 45]);

  const totalOnly = read({ features: ['60 m² tot.'] });
  assert.deepEqual([totalOnly.areaM2, totalOnly.builtAreaM2], [60, null]);

  const range = read({ features: ['45 a 90 m² tot.'] });
  assert.deepEqual([range.areaM2, range.builtAreaM2], [null, null]);
});

test('reads age and sale condition only when stated and never guesses', () => {
  const cases: [string[], number | null, 'new' | 'resale' | null][] = [
    [['5 años'], 5, null],
    [['1 año'], 1, null],
    [['Antigüedad: 12 años'], 12, null],
    [['A estrenar'], 0, 'new'],
    [['Estreno'], 0, 'new'],
    [['En construcción'], null, 'new'],
    [['Preventa'], null, 'new'],
    [['Reventa'], null, 'resale'],
    [['Usado'], null, 'resale'],
    [['5 años', 'Reventa'], 5, 'resale'],
    [['5 años', '10 años'], null, null],
    [['Nuevo', 'Reventa'], null, null],
    [['2 dorm.'], null, null],
  ];

  for (const [features, ageYears, saleCondition] of cases) {
    const listing = read({ features });
    assert.deepEqual([listing.ageYears, listing.saleCondition], [ageYears, saleCondition], JSON.stringify(features));
  }
});

test('reads parking as yes, no or missing', () => {
  assert.deepEqual(
    [['2 estac.'], ['0 estac.'], []].map((features) => read({ features }).parking),
    [true, false, null],
  );
});

test('keeps the price and currency the card shows', () => {
  const features = ['50 m² tot.'];
  const cases: [string, unknown][] = [
    ['USD 500', { amount: 500, currency: 'USD', usdAmount: null }],
    ['US$ 1,500', { amount: 1500, currency: 'USD', usdAmount: null }],
    ['S/. 1,500', { amount: 1500, currency: 'PEN', usdAmount: null }],
    ['S/ 1,500 - USD 400', { amount: 1500, currency: 'PEN', usdAmount: 400 }],
    ['S/ 3 500', null],
    ['EUR 500', { amount: 500, currency: null, usdAmount: null }],
    ['S/ 1,000 - S/ 2,000', null],
    ['S/ 1,000 - 2,000', null],
    ['Desde S/ 1,000', null],
    ['Consultar precio', null],
    ['', null],
  ];

  for (const [price, expected] of cases) assert.deepEqual(read({ price, features }).price, expected, price);
});

test('reads the maintenance with its own currency', () => {
  const cases: [string, unknown][] = [
    ['USD 50 Mantenimiento', { amount: 50, currency: 'USD' }],
    ['120 Mantenimiento', { amount: 120, currency: null }],
    ['Mantenimiento incluido', 'included'],
    ['Mantenimiento no incluido', null],
    ['', null],
  ];

  for (const [maintenance, expected] of cases) assert.deepEqual(read({ maintenance }).maintenance, expected, maintenance);
});

test('reads a structured price only when both ends of its range agree', () => {
  const price = (offers: object) =>
    extract(structured({ url: 'https://urbania.pe/inmueble/900000003', offers, name: 'Casa ficticia' })).listings[0]?.price;
  const range = { '@type': 'AggregateOffer', priceCurrency: 'PEN' };

  assert.deepEqual(price({ ...range, lowPrice: 900, highPrice: 900 }), { amount: 900, currency: 'PEN', usdAmount: null });
  assert.deepEqual(price({ price: 900 }), { amount: 900, currency: null, usdAmount: null });
  assert.equal(price({ ...range, lowPrice: 900, highPrice: 1200 }), undefined);
  assert.equal(price({ ...range, lowPrice: 900 }), undefined);
});

test('takes the id from the number that ends the link and rejects a listing without one', () => {
  const link = (href: string) => `data-to-posting="${href}"`;

  assert.equal(read({ attributes: link('/inmueble/invented-900000010?x=1') }).listingId, '900000010');
  assert.deepEqual(extract(card({ attributes: link('/inmueble/invented') })).rejections, [
    { reason: 'no stable id', count: 1 },
  ]);
  assert.deepEqual(extract(structured({ url: '/inmueble/invented', offers: { price: 900 } })).rejections, [
    { reason: 'no stable id', count: 1 },
  ]);
  assert.deepEqual(extract(card({ attributes: 'data-id="900000011" data-to-posting=""' })).rejections, [
    { reason: 'no link of its own', count: 1 },
  ]);
});

test('reads the type from the listing when the search does not state one', () => {
  const attributes = 'data-to-posting="/inmueble/alquiler-de-oficina-en-ventanilla-900000012"';
  const { operation, propertyType } = read({ attributes }, search('inmuebles'));

  assert.deepEqual([operation, propertyType], ['rent', 'office']);
  assert.equal(read({}, search('alquiler-de-casas-o-departamentos')).propertyType, 'other');
});

test('reads the operation and type that the search states', () => {
  const stated = (slug: string) => {
    const { operation, propertyType } = read({}, search(slug));
    return [operation, propertyType];
  };

  assert.deepEqual(stated('alquiler-temporal-de-departamentos'), ['vacation_rental', 'apartment']);
  assert.deepEqual(stated('alquiler-vacacional-de-casas'), ['vacation_rental', 'house']);
  assert.deepEqual(stated('alquiler-de-locales-comerciales'), ['rent', 'commercial']);
  assert.deepEqual(
    (() => {
      const { operation, propertyType } = read({ price: 'US$ 120,000' }, search('venta-de-penthouse'));
      return [operation, propertyType];
    })(),
    ['sale', 'other'],
  );
});

test('reads the published date of a structured listing', () => {
  const entity = { url: '/inmueble/900000003', offers: { price: 900 }, datePosted: '3/4/26' };

  assert.equal(extract(structured(entity)).listings[0].publishedAt, '2026-03-04');
});

test('reports a page whose only source is not valid JSON', () => {
  mock.method(console, 'error', () => {});
  const { listings, metadata } = extract('<script type="application/ld+json">{ broken</script>');

  assert.deepEqual(listings, []);
  assert.match(metadata.errors?.join() ?? '', /1 structured data blocks are not valid JSON/);
});

test('reports a block that is not valid JSON when the other blocks are the only source', () => {
  const entity = { '@type': 'Apartment', url: '/inmueble/invented-900000009', numberOfBedrooms: 1 };
  const { listings, rejections } = extract(`${structured(entity)}<script type="application/ld+json">{ broken</script>`);

  assert.equal(listings.length, 1);
  assert.deepEqual(rejections, [{ reason: 'no stable id', count: 1 }]);
});

test('skips a structured data block that is not valid JSON', () => {
  const html = `<script type="application/ld+json">{ broken</script>${card({})}`;

  assert.equal(extract(html).listings.length, 1);
});

test('recognises a property site by its host name', () => {
  const extractor = new RealEstateExtractorService();

  assert.equal(extractor.isRealEstateSite('https://www.urbania.pe/buscar'), true);
  assert.equal(extractor.isRealEstateSite('https://shop.example.test/?from=urbania.pe'), false);
  assert.equal(extractor.isRealEstateSite('https://noturbania.pe/'), false);
  assert.equal(extractor.isRealEstateSite('not a link'), false);
});

test('reads balcony and pets from card labels only, and furnished from the description too', () => {
  const stated = read({ features: ['Balcón', 'Sin amoblar', 'No acepta mascotas', 'Cochera'] });
  const [described] = extract(
    card({}).replace('</div>', '</div><div data-qa="POSTING_CARD_DESCRIPTION">Con balcón, amoblado</div>'),
  ).listings;

  assert.deepEqual(
    [stated.balcony, stated.furnished, stated.petsAllowed, stated.parking],
    [true, false, false, true],
  );
  assert.deepEqual([described.balcony, described.furnished], [null, true]);
});

test('fills the facts a card lacks from its structured data', () => {
  const entity = {
    url: '/inmueble/invented-900000009',
    numberOfBedrooms: 3,
    numberOfBathroomsTotal: 2,
    floorSize: { value: 80 },
    petsAllowed: true,
    amenityFeature: [{ name: 'Balcón', value: true }],
    datePosted: '2026-03-04',
  };
  const listing = extract(structured(entity) + card({ features: ['1 dorm.'] })).listings[0];

  assert.deepEqual(
    [listing.bedrooms, listing.bathrooms, listing.areaM2, listing.petsAllowed, listing.balcony, listing.publishedAt],
    [1, 2, 80, true, true, '2026-03-04'],
  );
});

test('reads the facts of a structured listing without cards', () => {
  const [listing] = extract(fixture('property-search-jsonld.html'), search('venta-de-casas')).listings;
  const [candidate] = new PostingCardStrategy('Urbania', 'urbania.pe').extract(fixture('property-search-jsonld.html'), RENTALS);

  assert.deepEqual([listing.bedrooms, listing.bathrooms, listing.areaM2, listing.balcony], [3, 2, 120, true]);
  assert.equal(candidate.address, 'Calle Imaginaria 456');
});
