import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { ProperatiStrategy } from '../src/services/real-estate-strategies/properati.strategy';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'properati-search-cards.html'), 'utf-8');
const SEARCH = 'https://www.properati.com.pe/s/valle-inventado/alquiler/2';
const extract = (html = PAGE) => new RealEstateExtractorService().extractListings(html, SEARCH);

beforeEach(() => {
  mock.method(console, 'log', () => {});
});

test('reads the cards and not the structured data', () => {
  const { listings, metadata } = extract();
  const [house, apartment] = listings;

  assert.equal(metadata.strategyUsed, 'Properati');
  assert.equal(metadata.parserVersion, 9);
  assert.equal(listings.length, 2);
  assert.deepEqual(
    [house.listingId, house.domain, house.url],
    ['inv-1', 'properati.com.pe', 'https://www.properati.com.pe/detalle/invented-1'],
  );
  assert.deepEqual([house.operation, house.propertyType, house.rentalUnit], ['rent', 'house', 'whole_home']);
  assert.deepEqual(house.price, { amount: 1234, currency: 'USD', usdAmount: null });
  assert.deepEqual([house.bedrooms, house.bathrooms, house.areaM2], [3, 2, 1080]);
  assert.deepEqual([house.parking, house.balcony], [true, null]);
  assert.equal(house.district, 'San Borja');
  assert.deepEqual([apartment.propertyType, apartment.district], ['apartment', 'Lima']);
  assert.deepEqual([apartment.bedrooms, apartment.bathrooms, apartment.areaM2], [1, 1, 40]);
  assert.deepEqual([apartment.parking, apartment.balcony], [null, true]);
  assert.deepEqual(apartment.price, { amount: 3950, currency: 'PEN', usdAmount: null });
});

test('leaves a building project out without failing the page', () => {
  const { rejections, unread, metadata } = extract();

  assert.deepEqual(rejections, [{ reason: 'no price, area or bedrooms', count: 1 }]);
  assert.deepEqual(unread, [['properati.com.pe', 'inv-3', 'other']]);
  assert.equal(metadata.errors, undefined);
});

test('any sign of a project is enough to leave it out', () => {
  const home = PAGE.replace('<span>PROYECTO</span>', '')
    .replace('Lima, Edificio Inventado', 'Departamento en Alquiler')
    .replace('Desde S/.700', 'S/.700');
  const signs = [
    ['Departamento en Alquiler</a>\n      <div data-test="snippet__price">S/.700', '<b>PROYECTO</b></a>\n      <div data-test="snippet__price">S/.700'],
    ['Departamento en Alquiler</a>\n      <div data-test="snippet__price">S/.700', 'Lima, Edificio Inventado</a>\n      <div data-test="snippet__price">S/.700'],
    ['S/.700', 'Desde S/.700'],
  ];

  assert.equal(extract(home).listings.length, 3);
  for (const [without, sign] of signs) {
    assert.deepEqual(extract(home.replace(without, sign)).unread, [['properati.com.pe', 'inv-3', 'other']], sign);
  }
});

test('reads the type of a home from the start of its title', () => {
  const typeOf = (start: string) => extract(PAGE.replace('Casa en Alquiler', start)).listings[0].propertyType;

  assert.deepEqual(
    ['Departamento amoblado en Alquiler', 'Oficina en Alquiler', 'Local Comercial'].map(typeOf),
    ['apartment', 'office', 'commercial'],
  );
});

test('reads if a rental is furnished from its amenities and its title', () => {
  const furnishedOf = (title: string, amenity: string, search = SEARCH) => {
    const page = PAGE.replace('Casa en Alquiler en Zona Azul', title).replace('>Cochera<', `>${amenity}<`);
    return new RealEstateExtractorService().extractListings(page, search).listings[0].furnished;
  };

  assert.equal(furnishedOf('Casa en Alquiler', 'Amoblado'), true);
  assert.equal(furnishedOf('Casa amoblada en Alquiler', 'Cochera'), true);
  assert.equal(furnishedOf('Casa sin amoblar en Alquiler', 'Cochera'), false);
  assert.equal(furnishedOf('Casa sin amoblar en Alquiler', 'Amoblado'), null);
  assert.equal(furnishedOf('Casa amoblada en Alqui...', 'Cochera'), null);
  assert.equal(furnishedOf('Casa en Alquiler', 'Cochera'), null);
  assert.equal(furnishedOf('Casa amoblada en Venta', 'Amoblado', SEARCH.replace('alquiler', 'venta')), null);
});

test('never stores or logs the title', () => {
  const log = mock.method(console, 'log', () => {});

  const result = extract(PAGE.replace('Casa en Alquiler', 'Casa amoblada en Alquiler, Titulillo'));

  assert.equal(result.listings[0].furnished, true);
  const output = JSON.stringify([result, log.mock.calls.map((call) => call.arguments)]);
  assert.doesNotMatch(output, /Titulillo|amoblada/i);
});

test('keeps a home whose price is on request, without a price', () => {
  const [house] = extract(PAGE.replace('USD1,234', 'Consultar precio')).listings;

  assert.deepEqual([house.listingId, house.price], ['inv-1', null]);
});

test('takes no district from a location without its four parts', () => {
  const [house] = extract(PAGE.replace('Zona Azul, San Borja, Lima, Lima', 'San Borja, Lima')).listings;

  assert.equal(house.district, null);
});

const districtAt = (location: string) =>
  extract(PAGE.replace('Zona Azul, San Borja, Lima, Lima', location)).listings[0].district;

test('takes the first part as the district when the second is a zone of Lima', () => {
  assert.equal(districtAt('Jesús María, Lima Centro, Lima, Lima'), 'Jesús María');
  assert.equal(districtAt('Zona Azul, Magdalena del Mar, Lima, Lima'), 'Magdalena del Mar');
});

test('needs no list of zones: an unknown one also gives the first part', () => {
  assert.equal(districtAt('Surco, Zona Inventada, Lima, Lima'), 'Surco');
});

test('gives no district when neither of the first two parts is one', () => {
  assert.equal(districtAt('Zona Azul, Valle Inventado, Lima, Lima'), null);
  assert.equal(districtAt('Zona Azul, Lima Centro, Lima, Lima'), null);
});

test('reads districts of Callao in either of the first two parts', () => {
  assert.equal(districtAt('Zona Azul, Bellavista, Callao, Callao'), 'Bellavista');
  assert.equal(districtAt('La Perla, Zona Inventada, Callao, Callao'), 'La Perla');
  assert.equal(districtAt('Zona Azul, Bellavista, Callao, Lima'), 'Bellavista');
  assert.equal(districtAt('Zona Azul, Mi Perú, Callao, Callao'), 'Mi Perú');
  assert.equal(districtAt('Zona Azul, Valle Inventado, Callao, Callao'), null);
});

test('reads districts of neighboring provinces in Lima department', () => {
  assert.equal(districtAt('Playa Inventada, Chilca, Cañete, Lima'), 'Chilca');
  assert.equal(districtAt('Chilca, Zona Inventada, Cañete, Lima'), 'Chilca');
  assert.equal(districtAt('Zona Azul, Chancay, Huaral, Lima'), 'Chancay');
  assert.equal(districtAt('Zona Azul, Santa Eulalia, Huarochirí, Lima'), 'Santa Eulalia');
  assert.equal(districtAt('Zona Azul, Valle Inventado, Cañete, Lima'), null);
});

test('gives no district for unknown provinces or departments', () => {
  assert.equal(districtAt('Zona Azul, Chilca, Huancayo, Junín'), null);
  assert.equal(districtAt('Zona Azul, Lugar Inventado, Provincia Inventada, Departamento Inventado'), null);
});

test('keeps addressKey null so district extraction does not change merging', () => {
  const [house] = extract(PAGE.replace('Zona Azul, San Borja, Lima, Lima', 'Playa Inventada, Chilca, Cañete, Lima')).listings;

  assert.deepEqual([house.district, house.address, house.addressKey], ['Chilca', null, null]);
});

test('a title that offers a room gives a room without the facts of the home', () => {
  const [room] = extract(PAGE.replace('Casa en Alquiler', 'Habitación en Alquiler')).listings;

  assert.deepEqual([room.rentalUnit, room.propertyType, room.bedrooms, room.areaM2], ['private_room', 'other', null, null]);
});

test('rejects a card without an id or a link', () => {
  const { rejections } = extract(PAGE.replace('data-idanuncio="inv-1"', '').replace('data-url="https://www.properati.com.pe/detalle/invented-2"', ''));

  assert.deepEqual(
    rejections.map(({ reason }) => reason).sort(),
    ['no link of its own', 'no price, area or bedrooms', 'no stable id'],
  );
});

test('a page without cards has no listings and no error', () => {
  const { listings, rejections, metadata } = extract('<main><p>Sin resultados</p></main>');

  assert.deepEqual([listings, rejections, metadata.errors], [[], [], undefined]);
});

test('reads fridge and washing machine for rentals from title and labels, leaves sales empty, and logs no text', () => {
  const log = mock.method(console, 'log', () => {});
  const saleSearch = SEARCH.replace('/alquiler/', '/venta/');
  const cardHtml = (title: string, label: string) =>
    PAGE.replace('Casa en Alquiler', title).replace('Cochera', label);

  const rentalResult = new RealEstateExtractorService().extractListings(
    cardHtml('Casa en Alquiler con refrigeradora. Titulillo', 'sin Lavadora'),
    SEARCH,
  );
  const [rental] = rentalResult.listings;
  const [sale] = new RealEstateExtractorService().extractListings(
    cardHtml('Casa en Venta con refrigeradora', 'Lavadora'),
    saleSearch,
  ).listings;

  assert.deepEqual([rental.fridge, rental.washingMachine], [true, false]);
  assert.deepEqual([sale.fridge, sale.washingMachine], [null, null]);
  const output = JSON.stringify([rentalResult, log.mock.calls.map((call) => call.arguments)]);
  assert.doesNotMatch(output, /Titulillo|refrigeradora|lavadora/i);
});

test('reads the operation from the search before the card title', () => {
  const saleSearch = SEARCH.replace('/alquiler/', '/venta/');
  const page = PAGE.replace('Casa en Alquiler en Zona Azul', 'Casa en venta ideal para alquiler').replace(
    'USD1,234',
    'USD145,000',
  );
  const [sale] = new RealEstateExtractorService().extractListings(page, saleSearch).listings;

  assert.equal(sale.operation, 'sale');
  assert.deepEqual(sale.price, { amount: 145000, currency: 'USD', usdAmount: null });
  assert.deepEqual([sale.bedrooms, sale.bathrooms, sale.areaM2, sale.parking], [3, 2, 1080, true]);
  assert.equal(sale.district, 'San Borja');
});

test('reads only the labelled sale price on a card with both rent and sale prices', () => {
  const saleSearch = SEARCH.replace('/alquiler/', '/venta/');
  const priceOf = (price: string) =>
    new RealEstateExtractorService().extractListings(PAGE.replace('USD1,234', price), saleSearch).listings[0].price;

  assert.deepEqual(
    priceOf('Venta: US$ 150,000 | Alquiler: S/ 3,200'),
    { amount: 150000, currency: 'USD', usdAmount: null },
  );
  assert.equal(priceOf('Venta o alquiler: US$ 150,000 / S/ 3,200'), null);
});

test('does not classify offices, shops or plots of land as apartments or houses', () => {
  const saleSearch = SEARCH.replace('/alquiler/', '/venta/');
  const typeOf = (start: string) =>
    new RealEstateExtractorService().extractListings(PAGE.replace('Casa en Alquiler', start), saleSearch).listings[0]
      .propertyType;

  assert.deepEqual(
    ['Oficina en Venta', 'Tienda en Venta', 'Local Comercial', 'Terreno en Venta', 'Lote en Venta'].map(typeOf),
    ['office', 'commercial', 'commercial', 'land', 'land'],
  );
});

test('reads built area, age and sale condition without swapping total area', () => {
  const saleSearch = SEARCH.replace('/alquiler/', '/venta/');
  const withLabels = (area: string, labels: string[]) => {
    const amenities = labels.map((label) => `<span data-test="principal-amenity-value">${label}</span>`).join('');
    const page = PAGE.replace('1,080 m²', area).replace('Casa en Alquiler', 'Casa en Venta').replace('USD1,234', 'USD145,000')
      .replace('<span data-test="principal-amenity-value">Cochera</span>', amenities);
    return new RealEstateExtractorService().extractListings(page, saleSearch).listings[0];
  };

  const both = withLabels('120 m²', ['95 m² cub.', '5 años', 'Reventa']);
  assert.deepEqual([both.areaM2, both.builtAreaM2, both.ageYears, both.saleCondition], [120, 95, 5, 'resale']);

  const builtOnly = withLabels('95 m² cub.', ['A estrenar']);
  assert.deepEqual([builtOnly.areaM2, builtOnly.builtAreaM2, builtOnly.ageYears, builtOnly.saleCondition], [null, 95, 0, 'new']);

  const totalOnly = withLabels('120 m²', []);
  assert.deepEqual([totalOnly.areaM2, totalOnly.builtAreaM2, totalOnly.ageYears, totalOnly.saleCondition], [120, null, null, null]);
});

test('the parser has a version', () => {
  assert.equal(new ProperatiStrategy().version, 9);
});

test('takes the photos of the swiper of the card, in order, without its copies or the agency', () => {
  const lazy = (photo: number) => `<img class="swiper-lazy swiper-no-swiping" data-src="/fotos/${photo}.jpg">`;
  const page = PAGE.replace(
    '<a data-test="snippet__title">Casa',
    `<div class="swiper-container gallery-swiper-container"><div class="swiper-wrapper">
       <div class="swiper-slide swiper-slide-duplicate swiper-slide-prev">${lazy(2)}</div>
       <div class="swiper-slide swiper-slide-duplicate-prev"><img class="swiper-no-swiping" src="/fotos/1.jpg"></div>
       <div class="swiper-slide swiper-slide-duplicate-active">${lazy(2)}</div>
       <div class="swiper-slide swiper-slide-duplicate swiper-slide-duplicate-active">${lazy(1)}</div>
     </div></div>
     <div class="bottom"><div class="agency"><div class="wl-agency-logo"><img src="/agencias/logo.jpg"></div>
     <div class="wl-agency-logo-premium"><img class="premium-icon" src="/agencias/premium.png"></div></div></div>
     <a data-test="snippet__title">Casa`,
  );

  assert.deepEqual(extract(page).galleries, [
    {
      listing: ['properati.com.pe', 'inv-1', 'rent'],
      images: [1, 2].map((photo) => ({ sizes: [{ url: `https://www.properati.com.pe/fotos/${photo}.jpg` }] })),
    },
    { listing: ['properati.com.pe', 'inv-2', 'rent'], images: [] },
  ]);
});
