import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amenityLabels, readSchemaOrgListing } from '../src/services/real-estate-strategies/schema-org';

test('reads the facts under their schema.org names', () => {
  const listing = readSchemaOrgListing({
    numberOfBedrooms: 2,
    numberOfBathroomsTotal: { value: 1 },
    floorSize: { value: 64, unitCode: 'MTK' },
    petsAllowed: false,
    amenityFeature: [{ name: 'Balcón', value: true }, { name: 'Cochera', value: 0 }, 'Amoblado'],
    datePosted: '2026-03-04',
    address: { streetAddress: 'Calle Imaginaria 123' },
  });

  assert.deepEqual(listing, {
    bedrooms: 2,
    bathrooms: 1,
    areaM2: 64,
    petsAllowed: false,
    balcony: true,
    parking: false,
    furnished: true,
    publishedAt: '2026-03-04',
    address: 'Calle Imaginaria 123',
  });
});

test('reads nothing that is not stated', () => {
  assert.deepEqual(readSchemaOrgListing({ numberOfRooms: 3, description: 'Con balcón' }), {});
});

test('skips an area that is not in square metres', () => {
  assert.deepEqual(readSchemaOrgListing({ floorSize: { value: 700, unitCode: 'FTK' } }), {});
});

test('gives the amenities as labels, and denies the ones the home does not have', () => {
  const amenities = [
    { name: 'Amoblado', value: true },
    { name: 'Balcón' },
    { name: 'Cochera', value: 2 },
    { name: 'Terraza', value: false },
    { name: 'Piscina', value: 0 },
    { name: 'Sin amoblar', value: false },
    { name: 'Ascensor', value: 'consultar' },
    { value: true },
    'Lavandería',
  ];

  assert.deepEqual(amenityLabels(amenities), ['Amoblado', 'Balcón', 'Cochera', 'sin Terraza', 'sin Piscina', 'Lavandería']);
  assert.deepEqual([amenityLabels(undefined), amenityLabels({ name: 'Amoblado', value: false })], [[], ['sin Amoblado']]);
});

test('reads pets from a text or from an amenity', () => {
  assert.equal(readSchemaOrgListing({ petsAllowed: 'No se aceptan mascotas' }).petsAllowed, false);
  assert.equal(readSchemaOrgListing({ amenityFeature: { name: 'Pet friendly' } }).petsAllowed, true);
});
