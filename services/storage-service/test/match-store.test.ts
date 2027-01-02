import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TursoMatchStore } from '../src/turso/match-store';
import { addAdvert, emptyDatabase } from './match-database';

test('reads the active whole homes with their facts and active links', async (t) => {
  const client = await emptyDatabase(t);
  await addAdvert(client, 'one.example.test', 'kept', { balcony: 1, parking: 0, price_currency: 'USD' });
  await addAdvert(client, 'one.example.test', 'delisted', { active: 0 });
  await addAdvert(client, 'one.example.test', 'room', { rental_unit: 'private_room', bedrooms: null });
  await addAdvert(client, 'one.example.test', 'holiday', { operation: 'vacation_rental' });
  await client.execute(`INSERT INTO home_sources (domain, listing_id, home_id, url, active, first_seen_at, last_seen_at)
    VALUES ('two.example.test', 'old', 'kept', 'https://two.example.test/old', 0, '2026-01-01', '2026-01-01')`);

  const { homes, pictures } = await new TursoMatchStore(client).read();

  assert.deepEqual(homes, [
    {
      homeId: 'kept',
      operation: 'rent',
      propertyType: 'apartment',
      price: { amount: 2500, currency: 'USD' },
      areaM2: 60.5,
      bedrooms: 2,
      bathrooms: null,
      district: 'Distrito Inventado',
      addressKey: null,
      balcony: true,
      parking: false,
      firstSeenAt: '2026-01-02T00:00:00.000Z',
      adverts: [{ site: 'one.example.test', url: 'https://one.example.test/kept' }],
    },
  ]);
  assert.deepEqual(pictures, []);
});

test('reads the pictures used by two or more active homes, with their host', async (t) => {
  const client = await emptyDatabase(t);
  await addAdvert(client, 'one.example.test', 'a', {}, ['shared', 'own']);
  await addAdvert(client, 'two.example.test', 'b', {}, ['shared'], 'other.example.com');
  await addAdvert(client, 'two.example.test', 'gone', { active: 0 }, ['own']);

  const { pictures } = await new TursoMatchStore(client).read();

  assert.deepEqual(pictures, [
    { homeId: 'a', offer: 'rent', site: 'one.example.test', host: 'photos.example.com', key: 'shared' },
    { homeId: 'b', offer: 'rent', site: 'two.example.test', host: 'other.example.com', key: 'shared' },
  ]);
});

test('reads the pictures of rooms and unclear homes, but not the homes', async (t) => {
  const client = await emptyDatabase(t);
  await addAdvert(client, 'one.example.test', 'a', {}, ['facade']);
  await addAdvert(client, 'one.example.test', 'room', { rental_unit: 'private_room', bedrooms: null }, ['facade']);
  await addAdvert(client, 'one.example.test', 'unclear', { rental_unit: 'unknown' }, ['facade']);

  const { homes, pictures } = await new TursoMatchStore(client).read();

  assert.deepEqual(homes.map(({ homeId }) => homeId), ['a']);
  assert.deepEqual(pictures.map(({ homeId }) => homeId).sort(), ['a', 'room', 'unclear']);
});

test('reads every home when there are more than one read holds', async (t) => {
  const client = await emptyDatabase(t);
  await client.execute(`INSERT INTO homes (home_id, operation, property_type, rental_unit, active, first_seen_at, last_seen_at)
    SELECT 'home-' || value, 'sale', 'house', 'whole_home', 1, '2026-01-02', '2026-01-02' FROM generate_series(1, 1201)`);

  const { homes } = await new TursoMatchStore(client).read();
  assert.equal(new Set(homes.map(({ homeId }) => homeId)).size, 1201);
});
