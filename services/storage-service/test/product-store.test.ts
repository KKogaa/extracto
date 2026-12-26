import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client } from '@libsql/client';
import type { Product } from '../src/types/product.types';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProductStore } from '../src/turso/product-store';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const product = (facts: Partial<Product> = {}): Product => ({
  productId: '900001',
  name: 'Invented kettle',
  price: { amount: 99.9, currency: 'PEN' },
  media: { urls: [] },
  availability: {},
  source: { domain: 'falabella', url: 'https://falabella.test/list', scrapedAt: new Date(0), jobId: 'invented-job' },
  seoUrl: 'https://falabella.test/product/900001',
  isSponsored: false,
  ...facts,
});
const priced = (amount: number, currency = 'PEN') => product({ price: { amount, currency } });

async function emptyStore(t: TestContext): Promise<{ client: Client; store: TursoProductStore }> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return { client, store: new TursoProductStore(client) };
}

async function rowsOf(client: Client, sql: string) {
  const { rows } = await client.execute(sql);
  return rows.map((row) => ({ ...row }));
}

const productRows = (client: Client) => rowsOf(client, 'SELECT * FROM products ORDER BY product_id');
const priceRows = (client: Client) =>
  rowsOf(client, 'SELECT product_id, observed_at, amount, currency FROM product_prices ORDER BY product_id, observed_at');
const amounts = async (client: Client) => (await priceRows(client)).map(({ amount }) => amount);

test('a new product has one row and one price', async (t) => {
  const { client, store } = await emptyStore(t);

  assert.equal(await store.saveProducts([product({ brand: 'Invented' })], at(0)), 1);

  const [{ details, ...row }, ...others] = await productRows(client);
  assert.deepEqual(others, []);
  assert.deepEqual(row, {
    domain: 'falabella',
    product_id: '900001',
    name: 'Invented kettle',
    brand: 'Invented',
    url: 'https://falabella.test/product/900001',
    price_amount: 99.9,
    price_currency: 'PEN',
    first_seen_at: at(0).toISOString(),
    last_seen_at: at(0).toISOString(),
  });
  assert.deepEqual(JSON.parse(String(details)), {
    price: { amount: 99.9, currency: 'PEN' },
    media: { urls: [] },
    availability: {},
    isSponsored: false,
  });
  assert.deepEqual(await priceRows(client), [
    { product_id: '900001', observed_at: at(0).toISOString(), amount: 99.9, currency: 'PEN' },
  ]);
});

test('the same price again updates the row and adds no price', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveProducts([product()], at(0));

  await store.saveProducts([product({ name: 'Invented kettle 2' })], at(1));

  const [row] = await productRows(client);
  assert.deepEqual(
    [row.name, row.first_seen_at, row.last_seen_at],
    ['Invented kettle 2', at(0).toISOString(), at(1).toISOString()],
  );
  assert.deepEqual(await amounts(client), [99.9]);
});

test('a new amount or currency adds a price', async (t) => {
  const { client, store } = await emptyStore(t);

  await store.saveProducts([priced(99.9)], at(0));
  await store.saveProducts([priced(89.9)], at(1));
  await store.saveProducts([priced(89.9, 'USD')], at(2));

  assert.deepEqual(
    (await priceRows(client)).map(({ amount, currency }) => [amount, currency]),
    [
      [99.9, 'PEN'],
      [89.9, 'PEN'],
      [89.9, 'USD'],
    ],
  );
});

test('the same page twice and overlapping pages leave the same rows', async (t) => {
  const { client, store } = await emptyStore(t);
  const page = [product(), product({ productId: '900002' })];
  await store.saveProducts(page, at(0));
  const once = [await productRows(client), await priceRows(client)];

  assert.equal(await store.saveProducts(page, at(0)), 0);
  assert.deepEqual([await productRows(client), await priceRows(client)], once);

  await store.saveProducts([page[1], product({ productId: '900003' })], at(1));

  assert.deepEqual(
    (await productRows(client)).map(({ product_id }) => product_id),
    ['900001', '900002', '900003'],
  );
  assert.equal((await priceRows(client)).length, 3);
});

test('an older page stored after a newer one changes nothing', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveProducts([priced(89.9)], at(1));

  assert.equal(await store.saveProducts([priced(99.9)], at(0)), 0);

  const [row] = await productRows(client);
  assert.deepEqual([row.price_amount, row.last_seen_at], [89.9, at(1).toISOString()]);
  assert.deepEqual(await amounts(client), [89.9]);
});

test('only the newest 100 prices remain', async (t) => {
  const { client, store } = await emptyStore(t);

  for (let price = 1; price <= 102; price++) await store.saveProducts([priced(price)], at(price));

  assert.deepEqual(
    await amounts(client),
    Array.from({ length: 100 }, (_, index) => index + 3),
  );
});

test('when one write of a page fails, nothing from the page is stored', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveProducts([product()], at(0));
  const before = [await productRows(client), await priceRows(client)];
  const refused = product({ productId: '900003', price: { amount: 0, currency: 'PEN' } });

  await assert.rejects(
    store.saveProducts([priced(89.9), product({ productId: '900002' }), refused], at(1)),
    /CHECK constraint failed/,
  );

  assert.deepEqual([await productRows(client), await priceRows(client)], before);
  assert.equal(await store.saveProducts([priced(89.9)], at(1)), 1);
});

test('saves started together run one at a time', async (t) => {
  const { client, store } = await emptyStore(t);

  await Promise.all([store.saveProducts([priced(99.9)], at(0)), store.saveProducts([priced(89.9)], at(1))]);

  assert.equal((await productRows(client)).length, 1);
  assert.deepEqual(await amounts(client), [99.9, 89.9]);
});

test('counts the stored products by domain', async (t) => {
  const { store } = await emptyStore(t);
  const elsewhere = product({ source: { domain: 'invented', url: 'https://invented.test', scrapedAt: new Date(0) } });
  await store.saveProducts([product(), product({ productId: '900002' }), elsewhere], at(0));

  assert.deepEqual(await store.getStats(), { totalProducts: 3, byDomain: { falabella: 2, invented: 1 } });
});

test('correctProducts updates the latest sighting and newest price in place without adding a price row', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveProducts([priced(99.9)], at(0));
  await store.saveProducts([priced(99.9)], at(1));

  assert.equal(await store.correctProducts([product({ name: 'Corrected kettle', price: { amount: 79.9, currency: 'PEN' } })], at(1)), 1);

  const [row] = await productRows(client);
  assert.deepEqual(
    [row.name, row.price_amount, row.first_seen_at, row.last_seen_at],
    ['Corrected kettle', 79.9, at(0).toISOString(), at(1).toISOString()],
  );
  assert.deepEqual(await priceRows(client), [
    { product_id: '900001', observed_at: at(0).toISOString(), amount: 79.9, currency: 'PEN' },
  ]);
});

test('correctProducts skips listings with a newer sighting and inserts missed products with the page date', async (t) => {
  const { client, store } = await emptyStore(t);
  await store.saveProducts([priced(99.9)], at(2));

  assert.equal(await store.correctProducts([priced(49.9), product({ productId: '900002', price: { amount: 59.9, currency: 'PEN' } })], at(1)), 1);

  const rows = await productRows(client);
  assert.deepEqual(
    rows.map(({ product_id, price_amount, first_seen_at, last_seen_at }) => [
      product_id,
      price_amount,
      first_seen_at,
      last_seen_at,
    ]),
    [
      ['900001', 99.9, at(2).toISOString(), at(2).toISOString()],
      ['900002', 59.9, at(1).toISOString(), at(1).toISOString()],
    ],
  );
  assert.deepEqual(await priceRows(client), [
    { product_id: '900001', observed_at: at(2).toISOString(), amount: 99.9, currency: 'PEN' },
    { product_id: '900002', observed_at: at(1).toISOString(), amount: 59.9, currency: 'PEN' },
  ]);
});
