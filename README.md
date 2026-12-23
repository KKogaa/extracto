# Extracto

A distributed web scraping platform that crawls e-commerce and real-estate websites,
extracts structured data (products with price history, property listings), and
persists everything to MongoDB. Built as a set of small, independently deployable
microservices coordinated through a Redis job queue. All four services live in this
monorepo under `services/`.

## What It Does

- **Collects pages** — headless Chromium workers (Playwright) run configurable action
  workflows (navigate, click, fill, wait, extract, screenshot).
- **Runs on a schedule** — cron-driven plans with pagination, batches and a pause
  between batches.
- **Extracts structured data** — parsers for the [supported sites](#supported-sites)
  normalize products and listings into a common schema.
- **Tracks history** — products keep a rolling price history; real-estate listings
  are auto-delisted when they stop appearing in crawls.
- **Containerized** — each service ships a `Dockerfile` and `k8s/` manifests. There is
  no deployment pipeline yet; CI builds and tests.

## Architecture

```
┌────────────┐   cron    ┌────────────┐   enqueue   ┌─────────┐   consume   ┌───────────────┐
│ Scheduler  │ ────────► │  Fetch API │ ─────────► │  Redis  │ ──────────► │ Spider Worker │
└────────────┘           └────────────┘            │ (BullMQ)│             │  (Playwright) │
                                                        └─────────┘             └───────┬───────┘
              submit                                           ▲ completed              │ result
        ┌────────────────┘                                     │                        ▼
        ▼                                                ┌─────┴──────────────────────────┐
    External                                          │        Storage Service          │
    Clients                                           │  ┌──────────────────────────┐   │
                                                      │  │ scrape_jobs (raw HTML)   │   │
                                                      │  │ products (price history) │   │
                                                      │  │ real_estate_listings     │   │
                                                      │  └──────────────────────────┘   │
                                                      └───────────────┬──────────────────┘
                                                                      ▼
                                                                ┌──────────┐
                                                                │ MongoDB  │
                                                                └──────────┘
```

### Data flow

1. **Scheduler** fires a cron plan (or a client hits the **Fetch API** directly).
2. **Fetch API** validates the request and pushes a job onto the Redis queue.
3. **Spider Worker** picks up the job, runs the Playwright action sequence, and
   returns HTML + extracted data.
4. **Storage Service** listens for completed jobs, saves the raw result, then picks
   product or property extraction from the URL's domain and upserts normalized
   records into MongoDB.

Step-by-step walkthrough: [`docs/EXECUTION_FLOW.md`](./docs/EXECUTION_FLOW.md).

## Services (monorepo)

| Service | Purpose | Tech |
|---|---|---|
| [`scheduler`](./services/scheduler) | Cron-based scraping plans with pagination | Node.js, node-cron |
| [`fetch-api`](./services/fetch-api) | REST API to submit/track scraping jobs | Fastify, BullMQ |
| [`spider-worker`](./services/spider-worker) | Headless browser worker executing action workflows | Playwright, BullMQ |
| [`storage-service`](./services/storage-service) | Persists results + extracts products / real-estate listings | MongoDB, BullMQ |

Each service ships its own `Dockerfile` and `k8s/` manifests. See each service's
`README.md` for details.

## Supported Sites

A site is supported when extracto has a parser for it.

**Product sites**
- Falabella (`falabella.com.pe`): parses the Next.js `__NEXT_DATA__` JSON. Its
  schedule is **on by default**.

**Property portals**
- Urbania (`urbania.pe`): parses listings from the page HTML. **Off by default**: its
  schedule ships with `"enabled": false`.

For any other product site, a generic fallback picks up common JSON shapes from the data
a job captures. It is best effort, not site support. Property extraction has no fallback.

To add a site, register a new extraction strategy. See
[`docs/storage-service/PRODUCT_EXTRACTION.md`](./docs/storage-service/PRODUCT_EXTRACTION.md).

## Collection

- **Open identity.** The worker sends Chromium's own user agent followed by
  `extracto/<version> (+https://github.com/KKogaa/extracto)`. It does not disguise
  automation, and it ignores a job's `User-Agent` and `sec-ch-ua*` headers.
- **No second identity.** A refused request is not retried under another one.
- **Defaults.** Starting the scheduler registers the enabled plans in
  [`services/scheduler/src/schedules/`](./services/scheduler/src/schedules): today the
  Falabella plan, every 12 hours. The Urbania plan runs only if you enable it or run it
  by hand with `--execute-now`.
- **Permission is your job.** extracto does not check `robots.txt`, a site's terms or
  any permission record. Check that you may collect from a site before you run a job or
  enable a plan.

## Quick Start

### Prerequisites
- Node.js 20+, npm
- Redis & MongoDB (local install or Docker)

### Local development (per service)
```bash
cd services/<service>
cp .env.example .env   # configure Redis + MongoDB
npm install
npm run dev
```

### Docker
Each service has its own `Dockerfile` (the spider-worker also has `Dockerfile.worker`).
None of them builds yet: they install production dependencies only, so `tsc` is missing
at `npm run build`.

### Kubernetes
Each service includes a `k8s/` directory with its deployment manifests.

## Tech Stack

- **Runtime:** Node.js 20 + TypeScript
- **Queue:** Redis + BullMQ
- **Scraping:** Playwright (Chromium)
- **Database:** MongoDB
- **API:** Fastify
- **Infra:** Docker, Kubernetes (per-service `k8s/` manifests)

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm run build` and `npm test` for each service
whose folder changed (`fixtures/` changes also count for `storage-service`), and always
tests the shared type shapes in `contracts/`. No deploy step.

## Project Layout

```
extracto/
├── services/
│   ├── scheduler/         # cron scraping plans
│   ├── fetch-api/         # REST API + queue producer
│   ├── spider-worker/     # Playwright scraping worker
│   └── storage-service/   # queue consumer + extraction + MongoDB
├── docs/                  # execution flow, extraction notes, per-service docs
├── contracts/             # shared type shape check
├── fixtures/              # captured pages and payloads for offline extraction checks
├── .github/workflows/     # CI (build and test)
└── README.md              # (this file)
```

## License

[MIT](./LICENSE)
