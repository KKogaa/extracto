# Extracto Storage Service

Queue consumer that listens for completed scraping jobs and persists their results
to MongoDB. It does three things:

1. **Saves the raw scrape job** (HTML, metadata, status) → `scrape_jobs` collection.
2. **Extracts & stores products** (with price history) → `products` collection.
3. **Extracts & stores real-estate listings** (with auto-delist) → `real_estate_listings` collection.

Extraction is driven by a **strategy pattern** that auto-detects the source site's
format (Falabella, generic e-commerce, Urbania) and normalizes records into a
common schema.

```
Redis Queue (BullMQ)
      │  job completed / failed event
      ▼
Storage Service (this)
      ├─► scrape_jobs           (raw HTML + metadata)
      ├─► products              (strategy-based extraction + price history)
      └─► real_estate_listings  (strategy-based extraction + stale delist)
```

## Features

- Listens to BullMQ `completed` / `failed` events for the `fetch-queue`
- Saves raw results with upsert (deduplication by `jobId`)
- **Product extraction engine** — stateless, auto-detects site format:
  - `FalabellaStrategy` — Next.js `__NEXT_DATA__` structure
  - `GenericStrategy` — common e-commerce JSON (fallback)
- **Real-estate extraction engine**:
  - `UrbaniaStrategy` — `urbania.pe` listings, the only property parser (the Urbania
    schedule is off by default)
- **Price history** — products record every price change (rolling window)
- **Stale-listing sweep** — listings not seen within a configurable window are marked inactive
- Creates optimized MongoDB indexes automatically
- Cleans jobs out of Redis after processing
- Graceful shutdown

## Routing: products vs real estate

The queue listener inspects the scraped `url`:

- If the domain matches a known real-estate site → real-estate extractor
- Otherwise → product extractor

Only `urbania.pe` has a property parser. URLs from `adondevivir.com`,
`properati.com.pe` and `nexoinmobiliario.pe` also take the real-estate path, but no
parser handles them: only the raw result is saved in `scrape_jobs`.

## Installation

```bash
npm install
```

## Configuration

Copy `.env.example` to `.env`:

```env
REDIS_HOST=localhost
REDIS_PORT=6379
MONGODB_URI=mongodb://admin:password@localhost:27017
MONGODB_DATABASE=extracto
NODE_ENV=development

# Real-estate stale-listing handling
STALE_LISTING_HOURS=26                  # mark inactive if unseen this long
STALE_SWEEP_INTERVAL_MINUTES=60         # how often to run the sweep
```

See `.env.example` for the local / k3s NodePort / k3s-internal connection options.

## Development

```bash
npm run dev      # tsx watch (hot reload)
```

## Production

```bash
npm run build
npm start
```

## Docker

> The image does not build yet: the Dockerfile installs production dependencies only, so
> `tsc` is missing at `npm run build`.

```bash
docker build -t extracto-storage-service .

docker run -d \
  -e REDIS_HOST=redis \
  -e MONGODB_URI=mongodb://admin:password@mongodb:27017 \
  --name extracto-storage \
  extracto-storage-service
```

## MongoDB Collections

### `scrape_jobs` — raw results
```typescript
{
  jobId: string,            // unique job identifier
  url: string,
  html: string,             // full HTML content
  screenshot?: string,      // base64 screenshot (if captured)
  statusCode?: number,
  headers?: object,
  fetchedAt: Date,          // when scraping completed
  storedAt: Date,           // when saved to MongoDB
  status: 'completed' | 'failed',
  error?: string,           // present on failed jobs
  actionResults?: array,
  extractedData?: object    // original captured data
}
```
Indexes: `jobId` (unique), `url`, `fetchedAt` (desc), `storedAt` (desc).

### `products` — normalized products with price history
```typescript
{
  productId: string,            // site's own product ID
  uniqueKey: string,            // "domain:productId" (unique)
  name: string,
  brand?: string,
  price: { amount: number, currency: string },
  rating?: object,
  media?: object,
  availability?: object,
  source: { domain: string, url: string, scrapedAt: Date, jobId?: string },
  firstSeenAt: Date,
  lastSeenAt: Date,
  lastUpdatedAt: Date,
  priceHistory: Array<{ price: { amount, currency }, recordedAt: Date }>,
  version: number               // increments on update
}
```
Indexes: `uniqueKey` (unique), `productId`, `source.domain`, `brand`, `price.amount`,
`rating.value`, plus text search on `name`/`brand`.

### `real_estate_listings` — normalized property listings
```typescript
{
  listingId: string,           // site's own listing ID
  uniqueKey: string,           // "domain:listingId" (unique)
  title: string,
  price?: object,
  location?: object,
  features?: object,           // bedrooms, bathrooms, area, etc.
  url: string,
  source: { domain: string, url: string, scrapedAt: Date, jobId?: string },
  active: boolean,             // false when delisted / unseen
  firstSeenAt: Date,
  lastSeenAt: Date,
  version: number
}
```

## How It Works

1. **Queue listener** subscribes to `completed` and `failed` events.
2. On `completed`: saves the raw result, then routes to product or real-estate
   extraction based on the URL domain.
3. The extractor auto-detects the format via `canHandle()` on each registered
   strategy and normalizes records into the common schema.
4. Records are **upserted** (insert-or-update) keyed by `domain:id` — existing
   records get updated and, for products, a new price-history entry is appended
   when the price changes.
5. On `failed`: saves a minimal record with the error reason.
6. Processed jobs are removed from Redis.
7. A periodic task marks real-estate listings as inactive if not seen within
   `STALE_LISTING_HOURS`.

## Querying Stored Data

This service exposes no HTTP endpoints — it is a background worker. Query MongoDB
directly or build a separate query API:

```javascript
// Recent product price changes
db.products.find({ "source.domain": "falabella" })
            .sort({ lastUpdatedAt: -1 }).limit(20)

// Active real-estate listings for a domain
db.real_estate_listings.find({ "source.domain": "urbania.pe", active: true })
```

## Adding a New Site Strategy

1. Implement `ExtractionStrategy` (products) or the real-estate equivalent under
   `src/services/extraction-strategies/` or `src/services/real-estate-strategies/`.
2. Implement `canHandle(data, url)` to match the site's URL/structure.
3. Register it with the corresponding extractor service.

See [`PRODUCT_EXTRACTION.md`](../../docs/storage-service/PRODUCT_EXTRACTION.md) for a full walkthrough.

## Monitoring

Logs stats every 30s, e.g.:
```
Queue Stats: { waiting: 0, active: 0, completed: 5, failed: 0 }
MongoDB Stats (Scrape Jobs): { totalJobs: 5, successfulJobs: 5, failedJobs: 0 }
MongoDB Stats (Products): { totalProducts: 48, byDomain: { falabella: 48 } }
MongoDB Stats (Real Estate): { ... }
```

## Project Structure

```
extracto-storage-service/
├── src/
│   ├── config/
│   │   └── index.ts
│   ├── services/
│   │   ├── queue-listener.service.ts          # event routing + cleanup
│   │   ├── storage.service.ts                 # scrape_jobs persistence
│   │   ├── product-extractor.service.ts       # strategy orchestrator (products)
│   │   ├── product-storage.service.ts         # products upsert + price history
│   │   ├── real-estate-extractor.service.ts   # strategy orchestrator (listings)
│   │   ├── real-estate-storage.service.ts     # listings upsert + stale sweep
│   │   ├── extraction-strategies/             # falabella / generic / base
│   │   └── real-estate-strategies/            # urbania
│   ├── types/
│   ├── index.ts                               # entry point
│   └── example.ts / test-extraction.ts        # manual extraction helpers
└── k8s/
```

More docs: [`docs/storage-service/`](../../docs/storage-service/) (product extraction, implementation, integration, refactoring notes).

## Related Projects

- [extracto-spider-worker](../spider-worker) — produces the results this service consumes
- [extracto-fetch-api](../fetch-api) — produces the jobs
- [extracto-scheduler](../scheduler) — schedules recurring scrapes

## License

[MIT](../../LICENSE)
