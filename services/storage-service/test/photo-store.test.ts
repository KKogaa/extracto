import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPhotoStore } from '../src/turso/photo-store';
import type { ListingPhotos } from '../src/types/listing-photos.types';

const SITE = 'one.example.test';
const SEARCH = `https://${SITE}/rentals`;
const SEEN = new Date('2026-03-10T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const allowed = () => true;
const urlOf = (name: string) => `https://photos.example.com/${name}.jpg`;
const photosOf = (listingId: string, ...names: string[]): ListingPhotos => ({
  listing: [SITE, listingId, 'rent'],
  photos: names.map((name) => ({ key: name, url: urlOf(name) })),
});

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const insert = (table: string, row: Record<string, InValue>) =>
    client.execute({
      sql: `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`,
      args: Object.values(row),
    });
  const addLink = async (code: string, listingId = code, operation = 'rent') => {
    const seen = { active: 1, first_seen_at: SEEN.toISOString(), last_seen_at: SEEN.toISOString() };
    await client.execute({
      sql: `INSERT INTO homes (home_id, operation, property_type, price_amount, price_currency, rental_unit, active, first_seen_at, last_seen_at)
        VALUES (?, ?, 'apartment', 2500, 'PEN', 'whole_home', 1, ?, ?) ON CONFLICT DO NOTHING`,
      args: [code, operation, seen.first_seen_at, seen.last_seen_at],
    });
    await insert('home_sources', { domain: SITE, listing_id: listingId, home_id: code, url: `${SEARCH}/${listingId}`, ...seen });
  };
  await addLink('a');
  await addLink('b');

  const store = new TursoPhotoStore(client);
  const rows = async () =>
    (await client.execute('SELECT listing_id, position, photo_key FROM listing_photos ORDER BY 1, 2')).rows.map(
      (row) => `${row.listing_id}${row.position} ${row.photo_key}`,
    );
  const countWrites = () => {
    const batch = t.mock.method(client, 'batch');
    return () => batch.mock.calls.filter(({ arguments: [, mode] }) => mode === 'write').length;
  };
  return { client, store, insert, addLink, rows, countWrites };
}

test('the kept photos follow the page: added, removed and reordered', async (t) => {
  const { store, rows } = await setUp(t);

  await store.save([photosOf('a', 'one', 'two'), photosOf('b', 'four')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 one', 'a2 two', 'b1 four']);

  await store.save([photosOf('a', 'three', 'two', 'one'), photosOf('b', 'four')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 three', 'a2 two', 'a3 one', 'b1 four']);

  await store.save([photosOf('a', 'one'), photosOf('b', 'four')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 one', 'b1 four']);
});

test('a photo keeps the day it was added when its listing is written again', async (t) => {
  const { client, store } = await setUp(t);
  const later = new Date(SEEN.getTime() + DAY_MS);
  const added = async () =>
    (await client.execute('SELECT photo_key, added_at FROM listing_photos ORDER BY position')).rows.map((row) => [
      row.photo_key,
      row.added_at,
    ]);
  await store.save([photosOf('a', 'one', 'two')], SEEN, allowed);
  await client.execute("UPDATE listing_photos SET added_at = NULL WHERE photo_key = 'two'");
  await client.execute({ sql: 'UPDATE home_sources SET last_seen_at = ?', args: [later.toISOString()] });

  await store.save([photosOf('a', 'three', 'two', 'one')], later, allowed);

  assert.deepEqual(await added(), [
    ['three', later.toISOString()],
    ['two', null],
    ['one', SEEN.toISOString()],
  ]);
});

test('photos that did not change are not written again', async (t) => {
  const { store, countWrites } = await setUp(t);
  const page = [photosOf('a', 'one', 'two'), photosOf('b')];
  await store.save(page, SEEN, allowed);
  const writes = countWrites();

  await store.save(page, SEEN, allowed);

  assert.equal(writes(), 0);
});

test('a page without any photo keeps the ones there are, and one listing without photos loses its own', async (t) => {
  const { store, rows } = await setUp(t);
  await store.save([photosOf('a', 'one'), photosOf('b', 'two')], SEEN, allowed);

  await store.save([photosOf('a'), photosOf('b')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 one', 'b1 two']);

  await store.save([photosOf('a'), photosOf('b', 'two')], SEEN, allowed);
  assert.deepEqual(await rows(), ['b1 two']);
});

test('a page older than the last sighting, or of an unknown listing, changes nothing', async (t) => {
  const { store, rows } = await setUp(t);
  await store.save([photosOf('a', 'one')], SEEN, allowed);

  await store.save([photosOf('a', 'old')], new Date(SEEN.getTime() - DAY_MS), allowed);
  await store.save([photosOf('unknown', 'two')], SEEN, allowed);

  assert.deepEqual(await rows(), ['a1 one']);
});

test('the permission is asked right before writing, and a refusal writes nothing', async (t) => {
  const { store, rows } = await setUp(t);
  let isOpen = true;
  const first = store.save([photosOf('a', 'one')], SEEN, () => isOpen);
  const second = store.save([photosOf('b', 'two')], SEEN, () => isOpen);

  const results = [await first];
  isOpen = false;
  results.push(await second, await store.save([photosOf('b', 'two')], SEEN, () => isOpen));

  assert.deepEqual([results[0], results[2]], [true, false]);
  assert.ok((await rows()).includes('a1 one'));
});

test('a save that fails does not stop the next one', async (t) => {
  const { store, rows } = await setUp(t);
  const refused = store.save([photosOf('a', 'one')], SEEN, () => {
    throw new Error('invented failure');
  });

  await assert.rejects(refused, /invented failure/);
  await store.save([photosOf('a', 'one')], SEEN, allowed);

  assert.deepEqual(await rows(), ['a1 one']);
});

test('a purge deletes only the photos no search allows today', async (t) => {
  const { client, store, insert, rows } = await setUp(t);
  await store.save([photosOf('a', 'one'), photosOf('b', 'two')], SEEN, allowed);
  const found = (listingId: string, search: string) =>
    insert('home_source_searches', { domain: SITE, listing_id: listingId, search });
  await found('a', SEARCH);
  await found('b', `${SEARCH}/ended`);
  await insert('photo_permissions', { search: SEARCH, starts_on: day(-5), ends_on: day(5) });
  await insert('photo_permissions', { search: `${SEARCH}/ended`, starts_on: day(-5), ends_on: day(-1) });

  assert.equal(await store.purge(day(0)), 1);

  assert.deepEqual(await rows(), ['a1 one']);
  assert.equal((await client.execute('SELECT * FROM homes')).rows.length, 2);
});

test('a photo taken down leaves every link of the home and does not come back', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('a', 'a-again');
  const page = [photosOf('a', 'one', 'two', 'three'), photosOf('a-again', 'two')];
  await store.save(page, SEEN, allowed);

  await store.takeDownPhoto('a', urlOf('two'), new Date());
  assert.deepEqual(await rows(), ['a1 one', 'a3 three']);

  await store.save(page, SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 one', 'a3 three']);

  await store.save([photosOf('a', 'zero', 'two', 'three')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 zero', 'a2 three']);
});

test('a photo taken down leaves the links that have it at another size', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('a', 'a-again');
  const again = photosOf('a-again', 'one', 'three');
  again.photos.push({ key: 'two', url: urlOf('two-large') });
  const page = [photosOf('a', 'one', 'two'), again];
  await store.save(page, SEEN, allowed);

  await store.takeDownPhoto('a', urlOf('one'), new Date());
  assert.equal(await store.takeDownPhoto('a', urlOf('two'), new Date()), 2);
  await store.save(page, SEEN, allowed);

  assert.deepEqual(await rows(), ['a-again2 three']);
});

test('a link with its first takedown also gets the earlier ones of the home', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('a', 'a-again');
  await store.save([photosOf('a', 'one', 'two'), photosOf('a-again', 'one')], SEEN, allowed);
  await store.takeDownPhoto('a', urlOf('two'), new Date());
  await store.save([photosOf('a', 'one'), photosOf('a-again', 'one', 'two', 'three')], SEEN, allowed);

  await store.takeDownPhoto('a', urlOf('one'), new Date());

  assert.deepEqual(await rows(), ['a-again3 three']);
});

test('a photo that a link gets after its takedown stays away', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('a', 'a-again');
  await store.save([photosOf('a', 'one', 'two'), photosOf('a-again', 'one')], SEEN, allowed);
  await store.takeDownPhoto('a', urlOf('one'), new Date());
  await store.takeDownPhoto('a', urlOf('two'), new Date());

  await store.save([photosOf('a', 'one', 'two'), photosOf('a-again', 'one', 'two', 'three')], SEEN, allowed);

  assert.deepEqual(await rows(), ['a-again1 three']);
});

test('taking down an address the home no longer has changes nothing', async (t) => {
  const { store, rows } = await setUp(t);
  await store.save([photosOf('a', 'one'), photosOf('b', 'two')], SEEN, allowed);

  assert.equal(await store.takeDownPhoto('a', urlOf('two'), new Date()), 0);

  assert.deepEqual(await rows(), ['a1 one', 'b1 two']);
});

test('a home taken down keeps every photo away, and the other homes keep theirs', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('a', 'a-again');
  const page = [photosOf('a', 'one'), photosOf('a-again', 'two'), photosOf('b', 'four')];
  await store.save(page, SEEN, allowed);

  await store.takeDownHome('a', new Date());
  await store.save([photosOf('a', 'one', 'new'), photosOf('a-again', 'two'), photosOf('b', 'four')], SEEN, allowed);

  assert.deepEqual(await rows(), ['b1 four']);
});

test('a takedown by any code of a joined home covers every advert of it', async (t) => {
  for (const code of ['a', 'b']) {
    const { client, store, rows } = await setUp(t);
    await client.execute("UPDATE homes SET shown_as = 'a' WHERE home_id = 'b'");
    await store.save([photosOf('a', 'one', 'two'), photosOf('b', 'two', 'three')], SEEN, allowed);
    assert.equal((await store.photosOfHome(code))?.stored.length, 4);

    await store.takeDownPhoto(code, urlOf('two'), new Date());
    assert.deepEqual(await rows(), ['a1 one', 'b2 three']);

    await store.takeDownHome(code, new Date());
    assert.deepEqual(await rows(), []);
  }
});

test('the photos of a home are read by its code, and an unknown code gives none', async (t) => {
  const { store } = await setUp(t);
  await store.save([photosOf('a', 'one', 'two')], SEEN, allowed);

  assert.deepEqual(await store.photosOfHome('a'), {
    stored: ['one', 'two'].map((name) => ({ source: SITE, url: urlOf(name) })),
    shown: [],
  });
  assert.equal(await store.photosOfHome('nowhere'), null);
});

const saleOf = (photos: ListingPhotos): ListingPhotos => ({ ...photos, listing: [SITE, photos.listing[1], 'sale'] });

test('the rental and the sale of one advert keep their own photos', async (t) => {
  const { store, addLink, rows } = await setUp(t);
  await addLink('sold', 'sale:a', 'sale');

  await store.save([photosOf('a', 'one'), saleOf(photosOf('a', 'two'))], SEEN, allowed);
  await store.save([saleOf(photosOf('a', 'three'))], SEEN, allowed);

  assert.deepEqual(await rows(), ['a1 one', 'sale:a1 three']);
});

test('what is taken down from one offer of an advert stays away from its other offers', async (t) => {
  for (const takesHome of [true, false]) {
    const { store, addLink, rows } = await setUp(t);
    await addLink('sold', 'sale:b', 'sale');
    await store.save(
      [photosOf('a', 'one'), photosOf('b', 'one', 'two'), saleOf(photosOf('b', 'one', 'two'))],
      SEEN,
      allowed,
    );
    for (const code of ['a', 'b']) {
      if (takesHome) await store.takeDownHome(code, new Date());
      else await store.takeDownPhoto(code, urlOf('one'), new Date());
    }
    assert.deepEqual(await rows(), takesHome ? [] : ['b2 two', 'sale:b2 two']);

    await store.save([saleOf(photosOf('b', 'one', 'two'))], SEEN, allowed);

    assert.deepEqual(await rows(), takesHome ? [] : ['b2 two', 'sale:b2 two']);
  }
});

test('an offer without the photo taken down from its advert is protected too', async (t) => {
  const { client, store, addLink } = await setUp(t);
  await addLink('sold', 'sale:a', 'sale');
  await store.save([photosOf('a', 'one')], SEEN, allowed);

  await store.takeDownPhoto('a', urlOf('one'), new Date());

  const { rows } = await client.execute('SELECT listing_id, photo_key FROM photo_takedowns ORDER BY 1');
  assert.deepEqual(rows.map((row) => [row.listing_id, row.photo_key]), [['a', 'one'], ['sale:a', 'one']]);
});

test('saveAdvert keeps page order on every offer, protects against card overwrite, respects takedowns, and purgeAdvert removes only advert rows', async (t) => {
  const { client, store, insert, addLink, rows } = await setUp(t);
  await addLink('sale-a', 'sale:a', 'sale');
  await store.save([photosOf('a', 'card-1'), photosOf('b', 'card-keep')], SEEN, allowed);

  const photo = (name: string) => ({ key: name, url: urlOf(name) });
  const advertPhotos = [photo('adv-1'), photo('adv-2'), photo('adv-3')];
  const day2 = new Date(SEEN.getTime() + DAY_MS);
  const day3 = new Date(SEEN.getTime() + 2 * DAY_MS);
  const day4 = new Date(SEEN.getTime() + 3 * DAY_MS);

  assert.equal(await store.saveAdvert(SITE, 'a', [], day2, allowed), true);
  assert.deepEqual(await rows(), ['a1 card-1', 'b1 card-keep']);

  assert.equal(await store.saveAdvert(SITE, 'a', advertPhotos, day2, () => false), false);
  assert.deepEqual(await rows(), ['a1 card-1', 'b1 card-keep']);

  assert.equal(await store.saveAdvert(SITE, 'a', advertPhotos, day2, allowed), true);
  assert.deepEqual(await rows(), [
    'a1 adv-1',
    'a2 adv-2',
    'a3 adv-3',
    'b1 card-keep',
    'sale:a1 adv-1',
    'sale:a2 adv-2',
    'sale:a3 adv-3',
  ]);

  await store.save([photosOf('a', 'card-only')], SEEN, allowed);
  assert.equal((await rows()).filter((entry) => entry.startsWith('a')).length, 3);

  await insert('advert_pages', {
    domain: SITE,
    advert_id: 'a',
    card_hash: 'h',
    card_version: 1,
    read_at: day4.toISOString(),
  });
  await store.saveAdvert(SITE, 'a', [photo('stale-1')], day3, allowed);
  assert.equal((await rows()).filter((entry) => entry.startsWith('a')).length, 3);

  await store.takeDownPhoto('a', urlOf('adv-2'), day4);
  await store.saveAdvert(SITE, 'a', advertPhotos, day4, allowed);
  assert.deepEqual(
    (await rows()).filter((entry) => entry.startsWith('a')),
    ['a1 adv-1', 'a3 adv-3'],
  );

  const addedBefore = await client.execute("SELECT added_at FROM listing_photos WHERE listing_id = 'a' AND photo_key = 'adv-1'");
  await store.saveAdvert(SITE, 'a', [photo('adv-1'), photo('adv-4')], new Date(day4.getTime() + DAY_MS), allowed);
  const addedAfter = await client.execute("SELECT added_at FROM listing_photos WHERE listing_id = 'a' AND photo_key = 'adv-1'");
  assert.equal(addedAfter.rows[0].added_at, addedBefore.rows[0].added_at);

  assert.equal(await store.purgeAdvert(SITE), 4);
  assert.deepEqual(await rows(), ['b1 card-keep']);
});
