# Extracto

A distributed web scraping platform that crawls e-commerce and real-estate websites,
extracts structured data (products with price history, property listings), and
persists everything to MongoDB. Built as a set of small, independently deployable
microservices coordinated through a Redis job queue. All four services live in this
monorepo under `services/`.

## What It Does

- **Scrapes at scale** — headless Chromium workers (Playwright) execute configurable
  action workflows (navigate, click, fill, wait, extract, screenshot) with anti-bot
  stealth.
- **Schedules automatically** — cron-driven plans with pagination, batch processing
  and rate limiting.
- **Extracts structured data** — a strategy-based engine auto-detects each site's
  format and normalizes products / listings into a common schema.
- **Tracks history** — products keep a rolling price history; real-estate listings
  are auto-delisted when they stop appearing in crawls.
- **Containerized** — each service ships a `Dockerfile` and `k8s/` manifests. There is
  no deployment pipeline yet; CI only builds.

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
4. **Storage Service** listens for completed jobs, saves the raw result, then runs
   the extraction engine which auto-detects whether the source is a product site
   (e.g. Falabella) or a real-estate site (e.g. Urbania) and upserts normalized
   records into MongoDB.

Step-by-step walkthrough: [`docs/EXECUTION_FLOW.md`](./docs/EXECUTION_FLOW.md).

## Services (monorepo)

| Service | Purpose | Tech |
|---|---|---|
| [`scheduler`](./services/scheduler) | Cron-based scraping plans with pagination + execution tracking | Node.js, node-cron |
| [`fetch-api`](./services/fetch-api) | REST API to submit/track scraping jobs | Fastify, BullMQ |
| [`spider-worker`](./services/spider-worker) | Headless browser worker executing action workflows | Playwright, BullMQ |
| [`storage-service`](./services/storage-service) | Persists results + extracts products / real-estate listings | MongoDB, BullMQ |

Each service ships its own `Dockerfile` and `k8s/` manifests. See each service's
`README.md` for details.

## Supported Sites

**E-commerce (products)**
- Falabella (Next.js `__NEXT_DATA__` parser)
- Generic fallback for common e-commerce JSON structures

**Real estate (listings)**
- Urbania (`urbania.pe`)
- Adondevivir (`adondevivir.com`)
- Properati (`properati.com.pe`)
- Nexoinmobiliario (`nexoinmobiliario.pe`)

Adding a new site is a matter of registering a new extraction strategy — see
[`docs/storage-service/PRODUCT_EXTRACTION.md`](./docs/storage-service/PRODUCT_EXTRACTION.md).

## Quick Start

### Prerequisites
- Node.js 22+, npm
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
Build and run individually — see the service READMEs.

### Kubernetes
Each service includes a `k8s/` directory with its deployment manifests.

## Tech Stack

- **Runtime:** Node.js 22 + TypeScript
- **Queue:** Redis + BullMQ
- **Scraping:** Playwright (Chromium) with stealth
- **Database:** MongoDB
- **API:** Fastify
- **Infra:** Docker, Kubernetes (per-service `k8s/` manifests)

## CI

`.github/workflows/ci.yml` runs `npm ci` and `npm run build` for each service whose
folder changed (`fixtures/` changes also build `storage-service`). No deploy step.

## Project Layout

```
extracto/
├── services/
│   ├── scheduler/         # cron scraping plans
│   ├── fetch-api/         # REST API + queue producer
│   ├── spider-worker/     # Playwright scraping worker
│   └── storage-service/   # queue consumer + extraction + MongoDB
├── docs/                  # execution flow, extraction notes, per-service docs
├── fixtures/              # captured pages and payloads for offline extraction checks
├── .github/workflows/     # CI (build only)
└── README.md              # (this file)
```

## License

MIT
