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
  no deployment pipeline yet; CI builds and tests, and checks the images on pull requests.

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
4. **Storage Service** listens for finished jobs, picks product or property
   extraction from the URL's domain, upserts normalized records into MongoDB and
   saves the raw result with how the job ended.

### Job outcomes

Each `scrape_jobs` record has a `state`, and a `failureReason` when it is `failed` or `needs_review`:

- `completed`: the page was collected and any listings found were saved.
- `failed`: an action failed (every action is required, and the first failure ends the
  job), the site answered with status 400 or higher (saved as `statusCode`, nothing
  extracted), or the listings could not be saved.
- `needs_review`: a page that should have listings yielded none. That is any supported
  property or Falabella URL, or a job that saved data.
- `unknown`: extraction did not finish, for example because the service stopped.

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
  by hand with `--execute-now`. Either plan's jobs are rejected without a permission
  record.
- **Permission records.** Nothing is collected without a
  [permission record](#permission-records). extracto does not check `robots.txt` or a
  site's terms: check those yourself before you record a permission.

### Permission records

The Fetch API and the Spider Worker each need `PERMISSION_RECORDS_PATH`, the path of a
JSON file they read at every check, so a change applies without a restart.
[`permissions.example.json`](./permissions.example.json) is an invented example. Keep the
real file, and any agreement or contact detail, out of the repo.

| Field | Meaning |
|---|---|
| `source` | Host name, matched exactly (`www.example.com` is not `example.com`) |
| `collect` | Path prefixes that may be collected; `/` is the whole site |
| `startDate`, `endDate` | First and last day, `YYYY-MM-DD` in UTC |
| `withdrawnDate` | Optional. The record stops permitting from this day |

- Each record counts on its own: to withdraw a source, mark every record it has.
- An unset path, a missing or invalid file, or an unknown field rejects every job.
- The API answers `403` with the reason. The worker checks again, and fails the job if a
  redirect, click, script or popup heads anywhere without permission, before the request
  is sent. No content from that job is saved.
- Only page navigations are checked. Images, scripts, frames and other requests a
  permitted page makes are not.
- **No record ships for Falabella or Urbania, so their jobs are rejected** until you add
  one.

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
Each service has its own `Dockerfile`; run `docker build` from the service folder. Pull
requests build the images of the changed services for `linux/arm64` and smoke test them.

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
├── permissions.example.json  # invented permission records
├── fixtures/              # captured pages and payloads for offline extraction checks
├── .github/workflows/     # CI (build and test)
└── README.md              # (this file)
```

## License

[MIT](./LICENSE)
