import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

type Facts = Record<string, InValue>;

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const DAY_MS = 24 * 60 * 60 * 1000;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const day = (offset: number) => daysAgo(-offset).slice(0, 10);
const searchOf = (domain: string) => `https://${domain}/search`;
const photoOf = (domain: string, name: string) => `https://photos.example.com/${domain}/${name}.jpg`;

function insert(client: Client, table: string, row: Facts) {
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}

function permit(client: Client, table: string, domain: string, startsOn = day(-30), endsOn = day(30)) {
  return insert(client, table, { search: searchOf(domain), starts_on: startsOn, ends_on: endsOn });
}

async function setUp(t: TestContext, photoDomains = [ONE, TWO]): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  await Promise.all([ONE, TWO].map((domain) => permit(client, 'search_permissions', domain)));
  await Promise.all(photoDomains.map((domain) => permit(client, 'photo_permissions', domain)));
  return client;
}

async function addHome(client: Client, code: string, facts: Facts = {}) {
  await insert(client, 'homes', {
    home_id: code,
    operation: 'rent',
    property_type: 'apartment',
    price_amount: 2500,
    price_currency: 'PEN',
    rental_unit: 'whole_home',
    active: 1,
    first_seen_at: daysAgo(1),
    last_seen_at: daysAgo(0),
    ...facts,
  });
}

async function addLink(client: Client, code: string, domain: string, photos: string[], facts: Facts = {}) {
  const key = { domain, listing_id: code };
  await insert(client, 'home_sources', {
    ...key,
    home_id: code,
    url: `https://${domain}/${code}`,
    active: 1,
    first_seen_at: daysAgo(1),
    last_seen_at: daysAgo(0),
    ...facts,
  });
  await insert(client, 'home_source_searches', { ...key, search: searchOf(domain) });
  await Promise.all(
    photos.map((name, index) =>
      insert(client, 'listing_photos', { ...key, position: index + 1, photo_key: name, url: photoOf(domain, name) }),
    ),
  );
}

function takeDown(client: Client, code: string, domain: string, photoKey: string) {
  return insert(client, 'photo_takedowns', {
    domain,
    listing_id: code,
    photo_key: photoKey,
    taken_down_at: daysAgo(0),
  });
}

async function readView(client: Client) {
  const { rows } = await client.execute('SELECT * FROM encaja_home_photos_v1 ORDER BY code, position');
  return rows.map((row) => ({ ...row }));
}

const rowsOf = (code: string, domain: string, names: string[]) =>
  names.map((name, index) => ({ code, position: index + 1, url: photoOf(domain, name), source: domain, copy_id: null }));

test('a home with allowed photos has one row per photo, in the order of the site', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front', 'kitchen', 'patio']);

  assert.deepEqual(await readView(client), rowsOf('home', ONE, ['front', 'kitchen', 'patio']));
});

test('a home on several sites takes every photo from the link that has the most', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front'], { first_seen_at: daysAgo(3) });
  await addLink(client, 'home', TWO, ['front', 'kitchen']);

  assert.deepEqual(await readView(client), rowsOf('home', TWO, ['front', 'kitchen']));
});

test('a tie goes to the link seen first', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front']);
  await addLink(client, 'home', TWO, ['patio'], { first_seen_at: daysAgo(3) });

  assert.deepEqual(await readView(client), rowsOf('home', TWO, ['patio']));
});

test('a link that is inactive or whose site does not allow photos is not chosen', async (t) => {
  const client = await setUp(t, [ONE]);
  await addHome(client, 'other-site');
  await addLink(client, 'other-site', ONE, ['front']);
  await addLink(client, 'other-site', TWO, ['front', 'kitchen']);
  await addHome(client, 'inactive-link');
  await addLink(client, 'inactive-link', ONE, ['front'], { active: 0 });

  assert.deepEqual(await readView(client), rowsOf('other-site', ONE, ['front']));
});

test('photos leave the view outside their permitted dates while the home stays', async (t) => {
  const client = await setUp(t, []);
  await permit(client, 'photo_permissions', ONE, day(-30), day(-1));
  await permit(client, 'photo_permissions', ONE, day(1), day(30));
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front']);

  assert.deepEqual(await readView(client), []);
  assert.equal((await client.execute('SELECT code FROM encaja_homes_v1')).rows.length, 1);
});

test('a home that is delisted or not seen for more than seven days has no photos', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'delisted', { active: 0, delisted_at: daysAgo(0) });
  await addLink(client, 'delisted', ONE, ['front']);
  await addHome(client, 'old', { last_seen_at: daysAgo(8) });
  await addLink(client, 'old', ONE, ['front'], { last_seen_at: daysAgo(8) });

  assert.deepEqual(await readView(client), []);
});

test('a photo taken down leaves no gap in the positions', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front', 'kitchen', 'patio']);
  await takeDown(client, 'home', ONE, 'kitchen');

  assert.deepEqual(await readView(client), rowsOf('home', ONE, ['front', 'patio']));
});

test('a home taken down shows no photos, also from a link that joins later', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front', 'kitchen']);
  await takeDown(client, 'home', ONE, '');
  await addLink(client, 'home', TWO, ['front', 'kitchen', 'patio']);

  assert.deepEqual(await readView(client), []);
});

test('a room has photos when its site allows them, and none when permission ends', async (t) => {
  const client = await setUp(t, [ONE]);
  await addHome(client, 'room-allowed', { rental_unit: 'private_room', property_type: 'room' });
  await addLink(client, 'room-allowed', ONE, ['bed', 'desk']);
  await addHome(client, 'room-denied', { rental_unit: 'shared_room', property_type: 'room' });
  await addLink(client, 'room-denied', TWO, ['bed']);

  assert.deepEqual(await readView(client), rowsOf('room-allowed', ONE, ['bed', 'desk']));
});

test('a sale home has photos when permitted and seen within 10 days, and loses them when ineligible', async (t) => {
  const client = await setUp(t, [ONE]);
  await addHome(client, 'sale-allowed', { operation: 'sale', price_amount: 180000, price_currency: 'USD' });
  await addLink(client, 'sale-allowed', ONE, ['living', 'kitchen']);
  await addHome(client, 'sale-nine-days', {
    operation: 'sale',
    price_amount: 180000,
    price_currency: 'USD',
    last_seen_at: daysAgo(9),
  });
  await addLink(client, 'sale-nine-days', ONE, ['living'], { last_seen_at: daysAgo(9) });
  await addHome(client, 'sale-old', {
    operation: 'sale',
    price_amount: 180000,
    price_currency: 'USD',
    last_seen_at: daysAgo(11),
  });
  await addLink(client, 'sale-old', ONE, ['living'], { last_seen_at: daysAgo(11) });
  await addHome(client, 'sale-denied', { operation: 'sale', price_amount: 180000, price_currency: 'USD' });
  await addLink(client, 'sale-denied', TWO, ['living']);
  await addHome(client, 'sale-office', {
    operation: 'sale',
    property_type: 'office',
    price_amount: 180000,
    price_currency: 'USD',
  });
  await addLink(client, 'sale-office', ONE, ['desk']);

  assert.deepEqual(await readView(client), [
    ...rowsOf('sale-allowed', ONE, ['living', 'kitchen']),
    ...rowsOf('sale-nine-days', ONE, ['living']),
  ]);
});

test('a sale photo taken down leaves no gap in the positions', async (t) => {
  const client = await setUp(t);
  await addHome(client, 'sale', { operation: 'sale', price_amount: 180000, price_currency: 'USD' });
  await addLink(client, 'sale', ONE, ['front', 'kitchen', 'patio']);
  await takeDown(client, 'sale', ONE, 'kitchen');

  assert.deepEqual(await readView(client), rowsOf('sale', ONE, ['front', 'patio']));
});

async function homeWithCopies(t: TestContext) {
  const client = await setUp(t);
  await addHome(client, 'home');
  await addLink(client, 'home', ONE, ['front', 'kitchen', 'patio']);
  const addCopy = (id: string, key: string, state: string, domain = ONE) =>
    insert(client, 'photo_copies', { copy_id: id, domain, photo_key: key, state, bytes: 1, changed_at: daysAgo(0) });
  const copyIds = async () => (await readView(client)).map(({ copy_id }) => copy_id);
  return { client, addCopy, copyIds };
}

test('a photo has its copy_id only when the copy is complete and its site allows copies', async (t) => {
  const { client, addCopy, copyIds } = await homeWithCopies(t);
  await addCopy('complete', 'front', 'copied');
  await addCopy('unfinished', 'kitchen', 'uploading');
  await addCopy('discarded', 'patio', 'deleting');
  await addCopy('of-other-site', 'patio', 'copied', TWO);
  assert.deepEqual(await copyIds(), [null, null, null]);

  await permit(client, 'photo_copy_permissions', TWO);
  assert.deepEqual(await copyIds(), [null, null, null]);

  await permit(client, 'photo_copy_permissions', ONE);
  assert.deepEqual(await copyIds(), ['complete', null, null]);
});

test('outside the dates of the copies the photo is shown without its copy_id', async (t) => {
  const { client, addCopy, copyIds } = await homeWithCopies(t);
  await addCopy('complete', 'front', 'copied');
  await permit(client, 'photo_copy_permissions', ONE, day(-30), day(-1));
  await permit(client, 'photo_copy_permissions', ONE, day(1), day(30));

  assert.deepEqual(await copyIds(), [null, null, null]);
});

test('a photo cannot have two copies that count, and a discarded one does not', async (t) => {
  const { addCopy } = await homeWithCopies(t);
  await addCopy('discarded', 'front', 'deleting');
  await addCopy('complete', 'front', 'copied');

  await assert.rejects(addCopy('second', 'front', 'copied'), /UNIQUE constraint failed/);
});
