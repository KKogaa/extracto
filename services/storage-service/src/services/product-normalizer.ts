import type { Product } from '../types/product.types';
import type { Rejection } from '../types/rejection.types';

type RejectionReason = 'no id' | 'no name' | 'no http(s) link' | 'no currency' | 'no price above 0';

const LINK_PROTOCOLS = ['http:', 'https:'];

export function normalizeProducts(products: Product[]): { products: Product[]; rejections: Rejection[] } {
  const productsByKey = new Map<string, Product>();
  const rejected = new Map<RejectionReason, number>();

  for (const product of products) {
    const clean = cleanProduct(product);
    if (typeof clean === 'string') {
      rejected.set(clean, (rejected.get(clean) ?? 0) + 1);
      continue;
    }
    productsByKey.set(JSON.stringify([clean.source.domain, clean.productId]), clean);
  }

  return {
    products: [...productsByKey.values()],
    rejections: [...rejected].map(([reason, count]) => ({ reason, count })),
  };
}

function cleanProduct({ rawData, ...product }: Product): Product | RejectionReason {
  const productId = readId(product.productId);
  if (productId === null) return 'no id';

  const name = readText(product.name);
  if (name === null) return 'no name';

  const link = readLink(product.seoUrl);
  if (link === null) return 'no http(s) link';

  const currency = readText(product.price.currency);
  if (currency === null) return 'no currency';

  const { amount } = product.price;
  if (!Number.isFinite(amount) || amount <= 0) return 'no price above 0';

  return {
    ...product,
    productId,
    name,
    brand: readText(product.brand) ?? undefined,
    seoUrl: link,
    price: { ...product.price, currency },
  };
}

function readId(value: unknown): string | null {
  return Number.isSafeInteger(value) ? String(value) : readText(value);
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readLink(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const link = new URL(value);
  return LINK_PROTOCOLS.includes(link.protocol) ? link.href : null;
}
