import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeProducts } from '../src/services/product-normalizer';
import type { Product } from '../src/types/product.types';

const product = (facts: Partial<Product> = {}): Product => ({
  productId: '900001',
  name: 'Invented kettle',
  price: { amount: 99.9, currency: 'PEN' },
  media: { urls: [] },
  availability: {},
  source: { domain: 'falabella', url: 'https://falabella.test/list', scrapedAt: new Date(0) },
  seoUrl: 'https://falabella.test/product/900001',
  isSponsored: false,
  ...facts,
});

test('keeps a complete product without its raw data', () => {
  const result = normalizeProducts([product({ rawData: { invented: true } })]);

  assert.deepEqual(result, { products: [{ ...product(), brand: undefined }], rejections: [] });
});

test('keeps one of each repeated product, the last one read', () => {
  const { products, rejections } = normalizeProducts([
    product(),
    product({ productId: '900002' }),
    product({ name: 'Invented kettle, restocked' }),
  ]);

  assert.deepEqual(
    products.map(({ productId, name }) => [productId, name]),
    [
      ['900001', 'Invented kettle, restocked'],
      ['900002', 'Invented kettle'],
    ],
  );
  assert.deepEqual(rejections, []);
});

test('rejects a product that lacks a required fact, with the reason', () => {
  const cases: [Partial<Product>, string][] = [
    [{ productId: ' ' }, 'no id'],
    [{ name: '' }, 'no name'],
    [{ seoUrl: '/product/900001' }, 'no http(s) link'],
    [{ seoUrl: 'ftp://falabella.test/900001' }, 'no http(s) link'],
    [{ price: { amount: 99.9, currency: '' } }, 'no currency'],
    [{ price: { amount: 0, currency: 'PEN' } }, 'no price above 0'],
    [{ price: { amount: -1, currency: 'PEN' } }, 'no price above 0'],
    [{ price: { amount: Number.NaN, currency: 'PEN' } }, 'no price above 0'],
  ];

  for (const [facts, reason] of cases) {
    assert.deepEqual(normalizeProducts([product(facts)]), { products: [], rejections: [{ reason, count: 1 }] });
  }
});

test('counts rejections by reason and keeps the rest', () => {
  const { products, rejections } = normalizeProducts([product({ name: '' }), product(), product({ name: ' ' })]);

  assert.equal(products.length, 1);
  assert.deepEqual(rejections, [{ reason: 'no name', count: 2 }]);
});
