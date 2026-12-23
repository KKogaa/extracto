# When Does Falabella Strategy Execute?

## Answer: Automatically when a scraping job completes

## Complete Flow

```mermaid
graph TD
    A[Spider Worker Scrapes Falabella] --> B[Extracts __NEXT_DATA__ JSON]
    B --> C[Pushes Result to Redis Queue]
    C --> D[Storage Service Queue Listener]
    D --> E{Has extractedData?}
    E -->|No| F[Only saves scrape_jobs]
    E -->|Yes| G[Saves scrape_jobs]
    G --> H[ProductExtractor.extractProducts]
    H --> I{Strategy Detection}
    I -->|Falabella Format| J[FalabellaStrategy.extract]
    I -->|Generic Format| K[GenericStrategy.extract]
    J --> L[Normalize Products]
    K --> L
    L --> M[ProductStorage.upsertProducts]
    M --> N{Product Exists?}
    N -->|Yes| O[UPDATE + Price History]
    N -->|No| P[INSERT New Product]
    O --> Q[Products Collection]
    P --> Q
```

## Execution Trigger

`queue-listener.service.ts` passes each finished job to `job-outcome.service.ts`:

```typescript
// 1. Save the raw scrape job, not yet decided
await this.storageService.saveResult(result, 'unknown');

// 2. Extract and save listings, which decides how the job ended
const outcome = await this.storeListings(result);

// 3. Save that outcome
await this.storageService.saveResult(result, outcome.state, outcome.reason);
```

## Key Requirements

For products to be extracted, the Spider Worker must:

1. **Extract the product JSON** from the page
2. **Include it in `extractedData`** field

Example Spider Worker code:

```typescript
// In extracto-spider-worker
const productData = await page.evaluate(() => {
  const script = document.getElementById('__NEXT_DATA__');
  return script ? JSON.parse(script.textContent) : null;
});

return {
  jobId: job.id,
  url: job.data.url,
  html: await page.content(),
  extractedData: productData,  // ← Critical!
  fetchedAt: new Date(),
};
```

## Strategy Selection (Stateless)

The `ProductExtractorService` auto-detects the format:

```typescript
// Checks each strategy in order
for (const strategy of this.strategies) {
  if (strategy.canHandle(data, url)) {
    return strategy.extract(data, url, jobId);
  }
}

// Falls back to GenericStrategy
return this.fallbackStrategy.extract(data, url, jobId);
```

### FalabellaStrategy.canHandle()

```typescript
canHandle(data: any, url: string): boolean {
  const isFalabellaUrl = url.includes('falabella.com');
  const hasNextJsStructure = data?.props?.pageProps?.results !== undefined;
  const hasFalabellaProducts = Array.isArray(data) && data[0]?.displayName;
  
  return isFalabellaUrl || hasNextJsStructure || hasFalabellaProducts;
}
```

## Unique Product Identification

Each product gets a unique key:

```typescript
uniqueKey = `${domain}:${productId}`
// Example: "falabella:20897639"
```

This allows:
- ✅ Same product from different domains = different records
- ✅ Same product scraped multiple times = upsert (update existing)
- ✅ Price history tracking

## MongoDB Collections

### scrape_jobs
- Raw HTML
- Metadata (URL, timestamp, domain, state)
- Original extractedData

### products
- Normalized product data
- uniqueKey (indexed)
- Price history
- Version tracking
- First/last seen timestamps

## Log Output Example

```
Job abc123 completed, saving to MongoDB...
Successfully stored job abc123
Extracted 48 products using Falabella strategy
Product upsert complete for job abc123: 48 new, 0 updated, 0 errors

MongoDB Stats (Products): {
  totalProducts: 48,
  byDomain: { falabella: 48 },
  byBrand: { XIAOMI: 12, SAMSUNG: 15, APPLE: 8, ... }
}
```

## Testing Without Full Setup

You can test extraction manually:

```typescript
import { ProductExtractorService } from './services/product-extractor.service';
import * as fs from 'fs';

const extractor = new ProductExtractorService();
const data = JSON.parse(fs.readFileSync('next_data.json', 'utf-8'));

const result = extractor.extractProducts(
  data,
  'https://www.falabella.com.pe/...',
  'test_001'
);

console.log(`Extracted ${result.metadata.totalExtracted} products`);
console.log(`Strategy: ${result.metadata.strategyUsed}`);
```

## Summary

**When:** Automatically when scraping job completes with `extractedData`  
**Where:** `queue-listener.service.ts` → `extractAndSaveProducts()`  
**How:** Strategy pattern auto-detects format (Falabella/Generic)  
**Storage:** Upsert to `products` collection with unique key `domain:productId`  
**Benefit:** Stateless, extensible for multiple e-commerce sites
