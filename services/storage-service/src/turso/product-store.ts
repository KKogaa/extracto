import type { Client, InStatement } from '@libsql/client';
import type { Product } from '../types/product.types';

const PRICES_KEPT = 100;

interface StoredRow {
  priceAmount: number;
  priceCurrency: string;
  lastSeenAt: string;
}

export class TursoProductStore {
  private lastSave: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: Client) {}

  saveProducts(products: Product[], observedAt: Date): Promise<number> {
    const save = this.lastSave.then(() => this.write(products, observedAt.toISOString()));
    this.lastSave = save.catch(() => undefined);
    return save;
  }

  async getStats(): Promise<{ totalProducts: number; byDomain: Record<string, number> }> {
    const { rows } = await this.client.execute('SELECT domain, COUNT(*) AS total FROM products GROUP BY domain');
    const byDomain = Object.fromEntries(rows.map(({ domain, total }) => [String(domain), Number(total)]));
    return { totalProducts: Object.values(byDomain).reduce((sum, total) => sum + total, 0), byDomain };
  }

  private async write(products: Product[], observedAt: string): Promise<number> {
    const stored = await this.readStored(products);
    const newer = products.filter((product) => {
      const row = stored.get(keyOf(product.source.domain, product.productId));
      return !row || row.lastSeenAt < observedAt;
    });
    const statements = newer.flatMap((product) =>
      planWrites(product, stored.get(keyOf(product.source.domain, product.productId)), observedAt),
    );

    if (statements.length > 0) await this.client.batch(statements, 'write');
    return newer.length;
  }

  private async readStored(products: Product[]): Promise<Map<string, StoredRow>> {
    const keys = products.map(({ source, productId }) => [source.domain, productId]);
    const { rows } = await this.client.execute({
      sql: `SELECT domain, product_id, price_amount, price_currency, last_seen_at FROM products
        WHERE (domain, product_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`,
      args: [JSON.stringify(keys)],
    });

    return new Map(
      rows.map((row) => [
        keyOf(String(row.domain), String(row.product_id)),
        {
          priceAmount: Number(row.price_amount),
          priceCurrency: String(row.price_currency),
          lastSeenAt: String(row.last_seen_at),
        },
      ]),
    );
  }
}

function keyOf(domain: string, productId: string): string {
  return JSON.stringify([domain, productId]);
}

function planWrites(product: Product, stored: StoredRow | undefined, observedAt: string): InStatement[] {
  const save = stored ? updateProduct(product, observedAt) : insertProduct(product, observedAt);
  const { amount, currency } = product.price;
  if (stored && stored.priceAmount === amount && stored.priceCurrency === currency) return [save];

  return [save, insertPrice(product, observedAt), trimPrices(product)];
}

function insertProduct(product: Product, observedAt: string): InStatement {
  return {
    sql: `INSERT INTO products (name, brand, url, price_amount, price_currency, details, last_seen_at,
        first_seen_at, domain, product_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [...columnValues(product), observedAt, observedAt, product.source.domain, product.productId],
  };
}

function updateProduct(product: Product, observedAt: string): InStatement {
  return {
    sql: `UPDATE products SET name = ?, brand = ?, url = ?, price_amount = ?, price_currency = ?, details = ?,
        last_seen_at = ?
      WHERE domain = ? AND product_id = ?`,
    args: [...columnValues(product), observedAt, product.source.domain, product.productId],
  };
}

function columnValues({ productId, name, brand, seoUrl, source, rawData, ...details }: Product) {
  return [name, brand ?? null, seoUrl, details.price.amount, details.price.currency, JSON.stringify(details)];
}

function insertPrice({ source, productId, price }: Product, observedAt: string): InStatement {
  return {
    sql: 'INSERT INTO product_prices (domain, product_id, observed_at, amount, currency) VALUES (?, ?, ?, ?, ?)',
    args: [source.domain, productId, observedAt, price.amount, price.currency],
  };
}

function trimPrices({ source, productId }: Product): InStatement {
  return {
    sql: `DELETE FROM product_prices WHERE domain = ? AND product_id = ? AND observed_at NOT IN (
        SELECT observed_at FROM product_prices WHERE domain = ? AND product_id = ?
        ORDER BY observed_at DESC LIMIT ?)`,
    args: [source.domain, productId, source.domain, productId, PRICES_KEPT],
  };
}
