import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { rebuildEncajaCacheStatements } from '../src/turso/encaja-cache';
import { emptyDatabase } from './match-database';

type Facts = Record<string, InValue>;

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const THREE = 'three.example.test';
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const day = (offset: number) => new Date(NOW + offset * DAY_MS).toISOString().slice(0, 10);
const searchOf = (site: string) => `https://${site}/search`;
const urlOf = (site: string, homeId: string) => `https://${site}/${homeId}`;

async function insertRows(client: Client, table: string, rows: Facts[]) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  await client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')})
      SELECT ${columns.map((column) => `value ->> '${column}'`).join(', ')} FROM json_each(?)`,
    args: [JSON.stringify(rows)],
  });
}

const homeRow = (homeId: string, facts: Facts = {}): Facts => ({
  home_id: homeId,
  operation: 'rent',
  property_type: 'apartment',
  price_amount: 2500,
  price_currency: 'PEN',
  area_m2: 60.5,
  bedrooms: 2,
  address: 'Calle Inventada',
  district: 'Distrito Inventado',
  rental_unit: 'whole_home',
  active: 1,
  first_seen_at: daysAgo(5),
  last_seen_at: daysAgo(1),
  shown_as: null,
  ...facts,
});

const linkRow = (site: string, homeId: string, facts: Facts = {}): Facts => ({
  domain: site,
  listing_id: homeId,
  home_id: homeId,
  url: urlOf(site, homeId),
  price_amount: 2500,
  price_currency: 'PEN',
  active: 1,
  first_seen_at: daysAgo(5),
  last_seen_at: daysAgo(1),
  ...facts,
});

const photoRows = (site: string, homeId: string, count: number): Facts[] =>
  Array.from({ length: count }, (_, index) => ({
    domain: site,
    listing_id: homeId,
    position: index + 1,
    photo_key: `${homeId}-${index + 1}`,
    url: `https://photos.example.com/${homeId}-${index + 1}.jpg`,
  }));

async function setUp(t: TestContext) {
  const client = await emptyDatabase(t);
  const permissions = [ONE, TWO, THREE].map((site) => ({ search: searchOf(site), starts_on: day(-30), ends_on: day(30) }));
  await insertRows(client, 'search_permissions', permissions);
  await insertRows(client, 'photo_permissions', permissions);

  const add = async (site: string, homeId: string, facts: Facts = {}, photos = 0) => {
    const row = homeRow(homeId, facts);
    await insertRows(client, 'homes', [row]);
    const { price_amount, price_currency, active, first_seen_at, last_seen_at } = row;
    await insertRows(client, 'home_sources', [
      linkRow(site, homeId, { price_amount, price_currency, active, first_seen_at, last_seen_at }),
    ]);
    await insertRows(client, 'home_source_searches', [{ domain: site, listing_id: homeId, search: searchOf(site) }]);
    if (photos > 0) await insertRows(client, 'listing_photos', photoRows(site, homeId, photos));
  };
  const rows = async (sql: string) => (await client.execute(sql)).rows.map((row) => ({ ...row }));
  const inBothBranches = async (sql: string) => {
    await client.execute('UPDATE encaja_cache_state SET dirty = 1 WHERE id = 1');
    const live = await rows(sql);
    await client.batch(rebuildEncajaCacheStatements(), 'write');
    assert.deepEqual(await rows(sql), live);
    return live;
  };
  const homes = () => inBothBranches('SELECT code, url, rent_amount, area_m2 FROM encaja_homes_v1 ORDER BY code');
  const photos = () => rows('SELECT code, position, url FROM encaja_home_photos_v1 ORDER BY code, position');
  const adverts = () => rows('SELECT * FROM encaja_home_adverts_v1 ORDER BY code, site');
  return { client, add, rows, inBothBranches, homes, photos, adverts };
}

test('joined homes are one row under the code of the group, and the others stay as they are', async (t) => {
  const { add, homes, rows } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) });
  await add(TWO, 'b', { shown_as: 'a' });
  await add(THREE, 'c', { shown_as: 'a' });
  await add(TWO, 'd');

  assert.deepEqual(await homes(), [
    { code: 'a', url: urlOf(ONE, 'a'), rent_amount: 2500, area_m2: 60.5 },
    { code: 'd', url: urlOf(TWO, 'd'), rent_amount: 2500, area_m2: 60.5 },
  ]);
  assert.deepEqual(await rows('SELECT * FROM encaja_home_codes_v1 ORDER BY code'), [
    { code: 'b', current_code: 'a' },
    { code: 'c', current_code: 'a' },
  ]);
});

test('joined homes for sale are one row too', async (t) => {
  const { add, inBothBranches } = await setUp(t);
  await add(ONE, 'a', { operation: 'sale', first_seen_at: daysAgo(6), price_amount: null, price_currency: null });
  await add(TWO, 'b', { operation: 'sale', shown_as: 'a', price_amount: 190000 });

  assert.deepEqual(await inBothBranches('SELECT code, url, sale_price_amount FROM encaja_sales_v1'), [
    { code: 'a', url: urlOf(TWO, 'b'), sale_price_amount: 190000 },
  ]);
});

test('the advert that misses the fewest facts is shown, then the one seen first, and rents are never mixed', async (t) => {
  const { add, client, homes } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6), area_m2: null, price_amount: 2400 });
  await add(TWO, 'b', { shown_as: 'a', price_amount: 2600 });
  await add(THREE, 'c', { shown_as: 'a', first_seen_at: daysAgo(4), price_amount: 2700 });
  assert.deepEqual(await homes(), [{ code: 'a', url: urlOf(TWO, 'b'), rent_amount: 2600, area_m2: 60.5 }]);

  await client.execute("UPDATE homes SET area_m2 = 61 WHERE home_id = 'a'");
  assert.deepEqual(await homes(), [{ code: 'a', url: urlOf(ONE, 'a'), rent_amount: 2400, area_m2: 61 }]);
});

test('a home stays under its code when the advert that gave the code is delisted, stale or not permitted', async (t) => {
  const { add, client, homes, photos, adverts } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) }, 3);
  await add(TWO, 'b', { shown_as: 'a' }, 1);
  const restore = "UPDATE homes SET active = 1, last_seen_at = (SELECT last_seen_at FROM homes WHERE home_id = 'b') WHERE home_id = 'a'";
  const gone = [
    "UPDATE homes SET active = 0 WHERE home_id = 'a'",
    `UPDATE homes SET last_seen_at = '${daysAgo(8)}' WHERE home_id = 'a'`,
    `DELETE FROM search_permissions WHERE search = '${searchOf(ONE)}'`,
  ];

  for (const change of gone) {
    await client.execute(restore);
    await client.execute(change);
    assert.deepEqual((await homes()).map(({ code, url }) => [code, url]), [['a', urlOf(TWO, 'b')]], change);
    assert.deepEqual((await photos()).map(({ code, url }) => [code, url]), [['a', 'https://photos.example.com/b-1.jpg']]);
    assert.deepEqual((await adverts()).map(({ code, site }) => [code, site]), [['a', TWO]]);
  }
});

test('the photos of a group come from one advert, the one with the most', async (t) => {
  const { add, photos } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) }, 1);
  await add(TWO, 'b', { shown_as: 'a' }, 2);

  assert.deepEqual(await photos(), [
    { code: 'a', position: 1, url: 'https://photos.example.com/b-1.jpg' },
    { code: 'a', position: 2, url: 'https://photos.example.com/b-2.jpg' },
  ]);
});

async function copy(client: Client, site: string, key: string, state = 'copied') {
  const row = { copy_id: createHash('md5').update(`${site}/${key}`).digest('hex'), domain: site, photo_key: key };
  await insertRows(client, 'photo_copies', [{ ...row, state, bytes: 1, changed_at: daysAgo(0) }]);
}

const permitCopies = (client: Client, site: string, ends = 30) =>
  insertRows(client, 'photo_copy_permissions', [{ search: searchOf(site), starts_on: day(-30), ends_on: day(ends) }]);

test('an advert with a usable copy comes before one with more photos and none', async (t) => {
  const { add, client, photos } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) }, 3);
  await add(TWO, 'b', { shown_as: 'a' }, 2);
  await permitCopies(client, ONE);
  await permitCopies(client, TWO);
  const shown = async () => (await photos()).map(({ url }) => String(url).split('/').at(-1));

  assert.deepEqual(await shown(), ['a-1.jpg', 'a-2.jpg', 'a-3.jpg']);

  await copy(client, TWO, 'b-2');
  assert.deepEqual(await shown(), ['b-1.jpg', 'b-2.jpg']);

  await copy(client, ONE, 'a-3');
  assert.deepEqual(await shown(), ['a-1.jpg', 'a-2.jpg', 'a-3.jpg']);
});

test('a copy that is not complete, not permitted or of a photo taken down does not choose the advert', async (t) => {
  const unusable: [string, (client: Client) => Promise<unknown>][] = [
    ['uploading', async (client) => Promise.all([permitCopies(client, TWO), copy(client, TWO, 'b-1', 'uploading')])],
    ['being deleted', async (client) => Promise.all([permitCopies(client, TWO), copy(client, TWO, 'b-1', 'deleting')])],
    ['not permitted', (client) => copy(client, TWO, 'b-1')],
    ['permission ended', async (client) => Promise.all([permitCopies(client, TWO, -1), copy(client, TWO, 'b-1')])],
    [
      'taken down',
      async (client) => {
        await permitCopies(client, TWO);
        await copy(client, TWO, 'b-1');
        const takenDown = [
          { domain: ONE, listing_id: 'a', photo_key: 'a-1' },
          { domain: TWO, listing_id: 'b', photo_key: 'b-1' },
        ];
        await insertRows(client, 'photo_takedowns', takenDown.map((row) => ({ ...row, taken_down_at: daysAgo(0) })));
      },
    ],
  ];

  for (const [name, arrange] of unusable) {
    await t.test(name, async (t) => {
      const { add, client, photos } = await setUp(t);
      await add(ONE, 'a', { first_seen_at: daysAgo(6) }, 4);
      await add(TWO, 'b', { shown_as: 'a' }, 2);
      await arrange(client);

      assert.equal((await photos())[0].url, `https://photos.example.com/${name === 'taken down' ? 'a-2' : 'a-1'}.jpg`);
    });
  }
});

test('a takedown on one advert hides the photos of the adverts of the group without their own', async (t) => {
  const { add, client, photos } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) }, 1);
  await add(TWO, 'b', { shown_as: 'a' }, 2);
  await insertRows(client, 'photo_takedowns', [{ domain: ONE, listing_id: 'a', photo_key: '', taken_down_at: daysAgo(0) }]);

  assert.deepEqual(await photos(), []);
});

test('every advert of a group is listed with its own price, and adverts that cannot be shown are left out', async (t) => {
  const { add, client, adverts } = await setUp(t);
  await add(ONE, 'a', { first_seen_at: daysAgo(6) });
  await add(TWO, 'b', { shown_as: 'a', price_amount: 2600.456 });
  await add(THREE, 'c', { shown_as: 'a', price_amount: null, price_currency: null });
  const extra = [
    linkRow(TWO, 'delisted', { home_id: 'a', active: 0 }),
    linkRow(TWO, 'stale', { home_id: 'a', last_seen_at: daysAgo(8) }),
    linkRow(THREE, 'contact', { home_id: 'a', url: 'https://wa.me/51999888777' }),
  ];
  await insertRows(client, 'home_sources', extra);
  await insertRows(
    client,
    'home_source_searches',
    extra.map(({ domain, listing_id }) => ({ domain, listing_id, search: searchOf(String(domain)) })),
  );

  const last_seen_at = daysAgo(1);
  assert.deepEqual(await adverts(), [
    { code: 'a', site: ONE, url: urlOf(ONE, 'a'), price_amount: 2500, price_currency: 'PEN', last_seen_at },
    { code: 'a', site: THREE, url: urlOf(THREE, 'c'), price_amount: null, price_currency: null, last_seen_at },
    { code: 'a', site: TWO, url: urlOf(TWO, 'b'), price_amount: 2600.46, price_currency: 'PEN', last_seen_at },
  ]);

  await client.execute({ sql: 'DELETE FROM search_permissions WHERE search = ?', args: [searchOf(TWO)] });
  assert.deepEqual((await adverts()).map(({ url }) => url), [urlOf(THREE, 'c')]);
});

test('12,000 homes in 3,000 groups are read in time, from the cache and live', async (t) => {
  const { client, rows } = await setUp(t);
  const sites = [ONE, TWO, THREE, 'four.example.test'];
  const fourth = [{ search: searchOf(sites[3]), starts_on: day(-30), ends_on: day(30) }];
  await insertRows(client, 'search_permissions', fourth);
  await insertRows(client, 'photo_permissions', fourth);
  const all = Array.from({ length: 12_000 }, (_, index) => {
    const group = Math.floor(index / 4);
    const site = sites[index % 4];
    return { site, homeId: `home-${index}`, code: `home-${group * 4}`, operation: group % 2 === 0 ? 'rent' : 'sale' };
  });
  await insertRows(
    client,
    'homes',
    all.map(({ homeId, code, operation }, index) =>
      homeRow(homeId, { operation, shown_as: homeId === code ? null : code, area_m2: index % 3 === 0 ? null : 60 }),
    ),
  );
  await insertRows(client, 'home_sources', all.map(({ site, homeId }) => linkRow(site, homeId)));
  await insertRows(
    client,
    'home_source_searches',
    all.map(({ site, homeId }) => ({ domain: site, listing_id: homeId, search: searchOf(site) })),
  );
  await insertRows(client, 'listing_photos', all.flatMap(({ site, homeId }) => photoRows(site, homeId, 5)));

  await insertRows(
    client,
    'photo_copy_permissions',
    sites.map((site) => ({ search: searchOf(site), starts_on: day(-30), ends_on: day(30) })),
  );
  await client.execute({
    sql: `INSERT INTO photo_copies (copy_id, domain, photo_key, state, bytes, changed_at)
      SELECT printf('%032x', rowid), domain, photo_key, 'copied', 1, ? FROM listing_photos WHERE domain <> ?`,
    args: [daysAgo(0), ONE],
  });

  const codesOf = (count: number) => Array.from({ length: count }, (_, index) => `'home-${index * 4}'`).join(', ');
  const codes = codesOf(20);
  const timed = async (sql: string) => {
    const start = performance.now();
    const found = await rows(sql);
    return { found, ms: Math.round(performance.now() - start) };
  };
  const readViews = async (branch: string) => {
    const lists = [await timed('SELECT * FROM encaja_homes_v1'), await timed('SELECT * FROM encaja_sales_v1')];
    const photos = await timed(`SELECT * FROM encaja_home_photos_v1 WHERE code IN (${codes})`);
    const adverts = await timed(`SELECT * FROM encaja_home_adverts_v1 WHERE code IN (${codes})`);
    const fifty = await timed(`SELECT * FROM encaja_home_photos_v1 WHERE code IN (${codesOf(50)})`);
    const one = await timed(`SELECT * FROM encaja_home_photos_v1 WHERE code IN (${codesOf(1)})`);
    const byCode = [photos, adverts, fifty, one];
    t.diagnostic(`${branch}: ${[...lists, ...byCode].map(({ ms }) => `${ms} ms`).join(', ')}`);

    assert.deepEqual([...lists, ...byCode].map(({ found }) => found.length), [1500, 1500, 100, 80, 250, 5]);
    assert.ok(lists.every(({ ms }) => ms < 5_000), 'a list takes too long');
    assert.ok(byCode.every(({ ms }) => ms < 1_000), 'photos or adverts take too long');
    return lists.map(({ found }) => found.map((row) => JSON.stringify(row)).sort());
  };

  await client.execute('UPDATE encaja_cache_state SET dirty = 1 WHERE id = 1');
  const live = await readViews('live');
  await client.batch(rebuildEncajaCacheStatements(), 'write');
  assert.deepEqual(await readViews('cache'), live);
});
