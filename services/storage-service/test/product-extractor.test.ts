import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProductExtractorService } from '../src/services/product-extractor.service';

test('extracts invented Falabella-shaped results and skips items without an id', () => {
  const data = {
    props: {
      pageProps: {
        results: [
          { productId: 'P-1', displayName: 'Invented phone', prices: [{ type: 'internetPrice', price: ['1,299'], symbol: 'S/ ' }] },
          { displayName: 'Invented banner' },
        ],
      },
    },
  };

  const { products, metadata } = new ProductExtractorService().extractProducts(data, 'https://www.falabella.com.pe/invented');

  assert.equal(metadata.strategyUsed, 'Falabella');
  assert.deepEqual(
    products.map(({ productId, price }) => [productId, price.amount, price.currency]),
    [['P-1', 1299, 'PEN']],
  );
});
