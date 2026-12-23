import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf-8');
const search = (slug: string) => `https://urbania.pe/buscar/${slug}-en-valle-inventado--ciudad-ficticia--ciudad-ficticia`;

beforeEach(() => {
  mock.method(console, 'log', () => {});
});

test('extracts every field of the posting cards', () => {
  const { listings } = new RealEstateExtractorService().extractListings(
    fixture('property-search-cards.html'),
    search('alquiler-de-departamentos'),
  );

  const [full, sparse] = listings;
  assert.equal(listings.length, 2);
  assert.equal(full.listingId, '900000001');
  assert.equal(full.source.url, 'https://urbania.pe/inmueble/invented-900000001');
  assert.equal(full.title, 'Calle Imaginaria 123, Valle Inventado');
  assert.equal(full.listingType, 'rent');
  assert.equal(full.propertyType, 'apartment');
  assert.deepEqual(full.price, {
    amount: 1234,
    currency: 'PEN',
    period: 'monthly',
    usdAmount: 321,
    maintenance: 111,
    maintenanceCurrency: 'PEN',
    pricePerSqm: 24.68,
  });
  assert.equal(full.location.district, 'Valle Inventado');
  assert.equal(full.location.neighborhood, 'Zona Azul');
  assert.deepEqual(full.details, { totalArea: 50, bedrooms: 2, bathrooms: 1, parkingSpaces: 1 });
  assert.deepEqual(full.images, ['https://images.example.test/avisos/invented-1.jpg']);
  assert.deepEqual(full.metadata?.publishedAt, new Date(Date.UTC(2026, 2, 4)));
  assert.deepEqual(sparse.price, { amount: 500, currency: 'USD', period: 'monthly' });
});

test('falls back to the JSON-LD block when a page has no cards', () => {
  const { listings } = new RealEstateExtractorService().extractListings(
    fixture('property-search-jsonld.html'),
    search('venta-de-casas'),
  );

  assert.deepEqual(
    listings.map(({ listingId, title, price, location }) => ({ listingId, title, price, district: location.district })),
    [
      {
        listingId: '900000003',
        title: 'Casa ficticia en Valle Inventado',
        price: { amount: 98765, currency: 'USD', period: 'one_time' },
        district: 'Valle Inventado',
      },
    ],
  );
});
