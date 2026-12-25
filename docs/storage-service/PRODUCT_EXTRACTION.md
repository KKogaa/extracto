# Product Extraction & Storage System

This is a **stateless, strategy-based** product extraction system that can handle multiple e-commerce websites.

## Architecture

### Key Components

1. **ExtractionStrategy Interface** - Each website implements this
2. **ProductExtractorService** - Stateless orchestrator that auto-detects formats
3. **TursoProductStore** - stores clean products in Turso
4. **Website Strategies** - Pluggable extractors (Falabella, Generic, etc.)

### Benefits

- ✅ **Stateless**: Pure functions, no side effects
- ✅ **Extensible**: Add new sites by registering strategies
- ✅ **Auto-detection**: Automatically selects the right parser
- ✅ **One row per product**: Collecting it again updates it, price changes are kept
- ✅ **Unique IDs**: Uses `domain:productId` composite key

## Usage

### Basic Example

\`\`\`typescript
import { ProductExtractorService } from './services/product-extractor.service';
import { normalizeProducts } from './services/product-normalizer';

const extractor = new ProductExtractorService();

// Extract products (auto-detects format)
const result = extractor.extractProducts(
  rawData,
  'https://www.falabella.com.pe/...',
  'job_123'
);

console.log(`Extracted ${result.metadata.totalExtracted} products`);
console.log(`Strategy used: ${result.metadata.strategyUsed}`);

// Clean, then store with a TursoProductStore
const { products } = normalizeProducts(result.products);
await store.saveProducts(products, new Date());
\`\`\`

### Adding a New Website Strategy

\`\`\`typescript
import { ExtractionStrategy, Product } from '../types/product.types';
import { BaseExtractionStrategy } from './base.strategy';

export class AmazonStrategy extends BaseExtractionStrategy implements ExtractionStrategy {
  readonly name = 'Amazon';

  canHandle(data: any, url: string): boolean {
    return url.includes('amazon.com') || data?.asin !== undefined;
  }

  extract(data: any, url: string, jobId?: string): Product[] {
    // Custom Amazon parsing logic
    const domain = this.extractDomain(url);
    return data.items.map(item => this.normalizeProduct(item, domain, url, jobId));
  }

  private normalizeProduct(item: any, domain: string, url: string, jobId?: string): Product {
    // Transform Amazon format to standard Product format
    return this.createBaseProduct(
      item.asin,
      item.title,
      { amount: this.parsePrice(item.price), currency: 'USD' },
      domain,
      url,
      jobId
    );
  }
}

// Register it
extractor.registerStrategy(new AmazonStrategy());
\`\`\`

## Data Model

### Product Schema

\`\`\`typescript
interface Product {
  productId: string;           // Website's product ID
  name: string;
  brand?: string;
  price: ProductPrice;         // Current price
  rating?: ProductRating;
  media: ProductMedia;
  availability: ProductAvailability;
  source: {
    domain: string;            // e.g., "falabella"
    url: string;
    scrapedAt: Date;
    jobId?: string;
  };
  // ... more fields
}
\`\`\`

### Stored data

See [the Turso tables](../../services/storage-service/README.md#turso-tables). `rawData` is
not stored.

## Supported Formats

### Falabella

- Next.js `__NEXT_DATA__` structure
- Direct product arrays
- Single product objects

### Generic (Fallback)

- Handles common e-commerce JSON structures
- Supports various field naming conventions
- Auto-detects product-like objects

## Running the Check

```bash
# Extraction only, no database
npx tsx src/test-extraction.ts
```

## Price History

A price row is added when the amount or currency changes. The newest 100 are kept.
