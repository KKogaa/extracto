import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';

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
  assert.equal(listings.length, 2);
  assert.deepEqual(
    [house.listingId, house.domain, house.url],
    ['inv-1', 'properati.com.pe', 'https://www.properati.com.pe/detalle/invented-1'],
  );
  assert.deepEqual([house.operation, house.propertyType, house.rentalUnit], ['rent', 'house', 'whole_home']);
  assert.deepEqual(house.price, { amount: 1234, currency: 'USD', usdAmount: null });
  assert.deepEqual([house.bedrooms, house.bathrooms, house.areaM2], [3, 2, 80]);
  assert.equal(house.district, 'Valle Inventado');
  assert.deepEqual([apartment.propertyType, apartment.bedrooms, apartment.district], ['apartment', 1, 'Valle Inventado']);
  assert.deepEqual(apartment.price, { amount: 950, currency: 'PEN', usdAmount: null });
});

test('leaves a building project out without failing the page', () => {
  const { rejections, unread, metadata } = extract();

  assert.deepEqual(rejections, [{ reason: 'no price, area or bedrooms', count: 1 }]);
  assert.deepEqual(unread, [['properati.com.pe', 'inv-3']]);
  assert.equal(metadata.errors, undefined);
});

test('either sign of a project is enough to leave it out', () => {
  const signs = [
    ['<span>PROYECTO</span>', ''],
    ['Desde S/.700', 'S/.700'],
    ['<div data-test="snippet__price">Desde S/.700', '<b>Desde</b><div data-test="snippet__price">S/.700'],
    ['<span>PROYECTO</span>\n      <a data-test="snippet__title">Departamento en Alquiler en Zona Azul</a>\n      <div data-test="snippet__price">Desde S/.700', '<div data-test="snippet__price">A partir de S/.700'],
  ];

  for (const [sign, without] of signs) {
    assert.deepEqual(extract(PAGE.replace(sign, without)).unread, [['properati.com.pe', 'inv-3']], sign);
  }
});

test('reads the type of a title with a second word before the operation', () => {
  const typeOf = (kind: string) => extract(PAGE.replace('Casa en Alquiler', `${kind} en Alquiler`)).listings[0].propertyType;

  assert.deepEqual([typeOf('Departamento amoblado'), typeOf('Local comercial')], ['apartment', 'commercial']);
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
