# Extracto Storage Service

Queue consumer that takes finished scraping jobs, cleans what they hold and stores only
the final records in [Turso](https://turso.tech) (libSQL): products, homes with all their
links, and price changes.

```
Redis Queue (BullMQ)
      │  completed jobs
      ▼
Storage Service (this)
      ├─► extract → clean → products, product_prices
      ├─► extract → clean → homes, home_sources, home_prices
      └─► one job_outcome log line per job
```

## Features

- Reads completed jobs from the `fetch-queue`, on each BullMQ `completed` event and once a
  minute, so jobs that finished while the service was down are stored too
- **Product extraction** — `FalabellaStrategy` (Next.js `__NEXT_DATA__`) and
  `GenericStrategy` (common e-commerce JSON, as a fallback)
- **Property extraction** — one parser per portal, under
  `src/services/real-estate-strategies/`
- **Price history** — a new row only when a price really changes
- **Stale-listing sweep** — links not seen within a configurable window are delisted
- Graceful shutdown

## Routing: products vs real estate

The queue listener inspects the scraped `url`:

- If the domain matches a known real-estate site → real-estate extractor
- Otherwise → product extractor

`urbania.pe` and `adondevivir.com` are read from their posting cards, and
`roommatesperu.com` and `roomver.com` from the labels on a listing's page.
`properati.com.pe` and `nexoinmobiliario.pe` are read only from schema.org
structured data: a page without it ends as `needs_review`.

## Rooms and whole homes

Each listing says what is rented: `whole_home`, `private_room`, `shared_room` (a bed or a
shared bedroom) or `unknown`. It comes from the words of the advert, then from its
category. `roommate_option` says the home is offered for sharing, and `rental_evidence`
says why.

- Words that offer a room, a bed or a shared home win over the category.
- `whole_home` needs a home category and no doubtful wording. Otherwise it is `unknown`.
- A listing is treated as a room when it is a private or shared room, or `unknown` and
  offered for sharing. A room never carries the bedrooms, bathrooms or area of the whole
  home (an area labelled as the room's own is kept), and is never merged with another
  record.

## Merging homes

The same home on several sites is one `homes` row with one `home_sources` row per link,
only when this proves it. In doubt, both are kept.

- Both are `whole_home`, and both state the same address fingerprint, area, bedrooms,
  operation and property type. Bathrooms, balcony and parking must not differ when both
  state them.
- The fingerprint needs the district, street type and name, street number and the unit
  (with the tower, if the page names one). Without a unit there is no fingerprint.
- Exactly one stored home must match, and it must have no other active link from the same
  site.
- A link leaves its home when other links are still active and it starts to contradict the
  home, or one of them is from the same site. A split is permanent: it does not rejoin by
  itself.

A home is delisted only when all its links are gone.

## Sources that are off

`roommatesperu.com` and `roomver.com/pais/peru` have parsers, but no permission record and
no schedule, so nothing is collected from them:

- **roommatesperu.com:** no permission record. Its WhatsApp button needs a login and has a
  bot check: never log in or pass it.
- **roomver.com:** no permission record, and its terms forbid copying its content without
  permission. It may be switched on only after its owner agrees in writing and that is
  recorded.

Live collection is **unproven**: the property parsers are tested only with invented pages,
and nothing here has run against a real site or the real database.

## Where to see failures

Failures are not stored in the database. There are two places.

**The log.** Each job ends in one `job_outcome` JSON line with its `state` (`completed`,
`failed` or `needs_review`), `reason`, `statusCode`, `saved` and `rejections`.
`needs_review` is a page that should have listings and yielded none. It can only be
examined from that reason. The log lasts as long as the pod's logs.

```bash
kubectl logs -n extracto deployment/extracto-storage-service | grep job_outcome
```

**Redis.** Jobs that failed in the worker stay in the queue's failed set, the newest 1,000.

```bash
redis-cli ZREVRANGE bull:fetch-queue:failed 0 9      # newest failed job ids
redis-cli HGET bull:fetch-queue:<id> failedReason
```

A completed job leaves Redis only after its clean records are in Turso, or after the log
says why it has none. While Turso can't be written, jobs wait in the queue and are tried
again every minute, and the worker pauses when 20 are waiting.

## Configuration

Copy `.env.example` to `.env` and set:

| Variable | Default | Meaning |
|---|---|---|
| `TURSO_DATABASE_URL` | none, required | `libsql://…` for Turso, or `file:local.db` for a local database |
| `TURSO_AUTH_TOKEN` | empty | Required for a remote database |
| `REDIS_HOST`, `REDIS_PORT` | `localhost`, `6379` | The queue |
| `STALE_LISTING_HOURS` | `26` | Delist links unseen this long |
| `STALE_SWEEP_INTERVAL_MINUTES` | `60` | How often to sweep |

## Migrations

The service never changes the tables. At startup it checks that the database has every
migration, and otherwise stops and asks you to run them.

```bash
npm run migrate                 # local database (file: URL)
npm run migrate -- --remote     # required for a remote database
```

It prints the database's host and the versions applied. Running it again changes nothing.

## Connecting the real database

This is a step for a human ([#54](https://github.com/KKogaa/extracto/issues/54)). Keep the
address and token out of the repo, issues and logs.

1. **Create the tables.** In this folder, after `npm ci`: `npm run migrate -- --remote`. Run
   it again whenever a release adds a migration, **before** deploying it.
2. **Create the secret** on the cluster. The values must have no quotes in `.env`, because
   `kubectl` would keep them. It prints no values.
   ```bash
   kubectl create namespace extracto --dry-run=client -o yaml | kubectl apply -f -
   kubectl create secret generic turso-secret -n extracto \
     --from-env-file=<(grep -E '^TURSO_(DATABASE_URL|AUTH_TOKEN)=' .env) \
     --dry-run=client -o yaml | kubectl apply -f -
   ```
3. **Renew the token before it expires** (about 2027-03-25). Create a new one, replace it in
   `.env`, repeat step 2 and run
   `kubectl rollout restart deployment/extracto-storage-service -n extracto`. If it expires,
   nothing is written and jobs wait in the queue.

## Development

```bash
npm install
npm run dev      # tsx watch (hot reload)
npm test         # in-memory database
```

## Production

```bash
npm run build
npm start
```

## Docker

```bash
docker build -t extracto-storage-service .

docker run -d \
  -e REDIS_HOST=redis \
  -e TURSO_DATABASE_URL -e TURSO_AUTH_TOKEN \
  --name extracto-storage \
  extracto-storage-service
```

## Turso tables

The schema is in `src/turso/migrations/`. Each product, and each listing of a site, has
exactly one row, so collecting it again updates that row.

| Table | One row per | Holds |
|---|---|---|
| `products` | `(domain, product_id)` | name, brand, link, current price, other details as JSON, first and last seen |
| `product_prices` | price change of a product | amount and currency, the newest 100 |
| `homes` | home | operation, type, price, maintenance, area, rooms, district, address fingerprint, features, rental and room facts, active or delisted, first and last seen |
| `home_sources` | `(domain, listing_id)` | the home it belongs to, link, price, active or delisted, first and last seen |
| `home_prices` | price change of a home | amount, currency and dollar amount of the lead link |
| `schema_migrations` | migration | version, name, when it was applied |

The lead link is the active one seen first. Price changes on another link are not kept,
only its current price.

**Not stored:** raw pages (HTML, screenshot, headers, action results, raw extracted data),
job outcomes, failures and rejected records; listing titles, descriptions, photos,
contacts and readable addresses. After a parser is fixed, old pages can't be read again
and must be collected again.

## Adding a New Site Strategy

1. Implement `ExtractionStrategy` (products) or the real-estate equivalent under
   `src/services/extraction-strategies/` or `src/services/real-estate-strategies/`.
2. Implement `canHandle(data, url)` to match the site's URL/structure.
3. Register it with the corresponding extractor service.

See [`PRODUCT_EXTRACTION.md`](../../docs/storage-service/PRODUCT_EXTRACTION.md) for a full walkthrough.

## Monitoring

Besides `job_outcome`, the log shows queue counts every 30s, and product and home counts
with each sweep.

## Project Structure

```
extracto-storage-service/
├── src/
│   ├── config/
│   │   └── index.ts
│   ├── services/
│   │   ├── queue-listener.service.ts          # queue events
│   │   ├── queue-drainer.ts                   # stores completed jobs
│   │   ├── job-outcome.service.ts             # extract, clean, save, log
│   │   ├── product-extractor.service.ts       # strategy orchestrator (products)
│   │   ├── real-estate-extractor.service.ts   # strategy orchestrator (listings)
│   │   ├── extraction-strategies/             # falabella / generic / base
│   │   └── real-estate-strategies/            # one per property portal
│   ├── turso/                                 # client, migrations, stores
│   ├── types/
│   ├── index.ts                               # entry point
│   └── test-extraction.ts                     # manual extraction check
└── k8s/
```

More docs: [`docs/storage-service/`](../../docs/storage-service/) (product extraction).

## Related Projects

- [extracto-spider-worker](../spider-worker) — produces the results this service consumes
- [extracto-fetch-api](../fetch-api) — produces the jobs
- [extracto-scheduler](../scheduler) — schedules recurring scrapes

## License

[MIT](../../LICENSE)
