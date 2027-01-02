# Extracto

A distributed web scraping platform that crawls e-commerce and real-estate websites,
extracts structured data (products with price history, property listings), and
stores the clean records in Turso. Built as a set of small, independently deployable
microservices coordinated through a Redis job queue. All four services live in this
monorepo under `services/`.

## What It Does

- **Collects pages** — headless Chromium workers (Playwright), presented as a normal
  desktop Chrome, run configurable action workflows (navigate, click, fill, wait, extract,
  screenshot).
- **Runs on a schedule** — cron-driven plans with pagination, batches and a pause
  between batches.
- **Extracts structured data** — parsers for the [supported sites](#supported-sites)
  normalize products and listings into a common schema.
- **Tracks history** — products and homes keep their real price changes; homes are
  delisted when all their links are missing from three complete collections in a row.
- **Containerized** — each service ships a `Dockerfile` and `k8s/` manifests. CI
  checks the images on pull requests and publishes them on every merge to `master`.

## Architecture

```
┌───────────┐  cron   ┌───────────┐ enqueue ┌─────────┐ consume ┌───────────────┐
│ Scheduler │ ──────► │ Fetch API │ ──────► │  Redis  │ ──────► │ Spider Worker │
└───────────┘         └───────────┘         │ (BullMQ)│ ◄────── │  (Playwright) │
                            ▲               └────┬────┘ result  └───────────────┘
                      External clients           │ completed jobs
                                                 ▼
                                        ┌─────────────────┐       ┌───────┐
                                        │ Storage Service │ ────► │ Turso │
                                        └────────┬────────┘       └───────┘
                                                 ▼ ▲ raw pages, 14 days
                                            ┌─────────┐
                                            │ MongoDB │
                                            └─────────┘
```

### Data flow

1. **Scheduler** fires a cron plan (or a client hits the **Fetch API** directly).
2. **Fetch API** validates the request and pushes a job onto the Redis queue.
3. **Spider Worker** picks up the job, runs the Playwright action sequence, and
   returns HTML + extracted data.
4. **Storage Service** saves each finished job's raw page in MongoDB, then picks product or
   property extraction from the URL's domain, cleans the records and stores only those in Turso.
   For sites with an advert plan whose record allows photos on their advert path (starting with
   `roomver.com` under `/aquilerhabitaciones`), it also requests each new or changed advert page
   once at a configured pace and daily limit.

### Job outcomes

Each job ends in one `job_outcome` log line with a `state`, and a `reason` when it is
`failed` or `needs_review`. Outcomes are not stored in Turso.

- `completed`: the page was collected and any records found were saved.
- `failed`: an action failed (every action is required, and the first failure ends the
  job), the site answered with status 400 or higher (nothing extracted), or extraction or
  storage failed.
- `needs_review`: a page that should have listings yielded none. That is any supported
  property or Falabella URL, or a job that saved data.

See [where to see failures](./services/storage-service/README.md#where-to-see-failures)
and [the Turso tables](./services/storage-service/README.md#turso-tables).

Step-by-step walkthrough: [`docs/EXECUTION_FLOW.md`](./docs/EXECUTION_FLOW.md).

## Services (monorepo)

| Service | Purpose | Tech |
|---|---|---|
| [`scheduler`](./services/scheduler) | Cron-based scraping plans with pagination | Node.js, node-cron |
| [`fetch-api`](./services/fetch-api) | REST API to submit/track scraping jobs | Fastify, BullMQ |
| [`spider-worker`](./services/spider-worker) | Headless browser worker executing action workflows | Playwright, BullMQ |
| [`storage-service`](./services/storage-service) | Extracts, cleans and stores products / real-estate listings | Turso, MongoDB, BullMQ |

Each service ships its own `Dockerfile` and `k8s/` manifests. See each service's
`README.md` for details.

## Supported Sites

A site is supported when extracto has a parser for it.

**Product sites**
- Falabella (`falabella.com.pe`): parses the Next.js `__NEXT_DATA__` JSON. Its
  schedule is off.

**Property portals**
- `urbania.pe`, `adondevivir.com` and `properati.com.pe`: read from the cards of a search page.
- `roomver.com`: read from the cards of a district page, or from a listing's page.
- `roommatesperu.com`: read from the cards of its list pages, or from a listing's page.
- `nexoinmobiliario.pe`: new building projects, not single homes, read from the list in the page's
  inline script and from schema.org structured data.

Every portal has a [schedule for Lima](./services/scheduler/README.md#default-schedules). All but
RoommatesPeru's search district by district.

The Urbania, Adondevivir, Properati, Roomver and RoommatesPeru plans have each saved listings from
one live page. No page past the first has been checked card by card (for all but Roomver, pages 2 to
10 are untested), and the other plans are **unproven**.
[What is not known yet about each site](./services/storage-service/README.md#what-the-card-readers-have-not-proven).

For any other product site, a generic fallback picks up common JSON shapes from the data
a job captures. It is best effort, not site support. Property extraction has no fallback.

To add a site, register a new extraction strategy. See
[`docs/storage-service/PRODUCT_EXTRACTION.md`](./docs/storage-service/PRODUCT_EXTRACTION.md).
[How rooms are told apart from whole homes](./services/storage-service/README.md#rooms-and-whole-homes)
and [the rule for merging homes](./services/storage-service/README.md#merging-homes) are in the
storage-service README.

## Collection

- **Browser identity.** The worker presents itself as a normal desktop Chrome, not as
  extracto or as an automated browser: `navigator.webdriver` is `false`, and the user
  agent and client hints come from the real Chromium version and platform, without the
  headless marker (shared workers still report it, and on arm64 the architecture hint
  says `x86`). A job's
  `User-Agent` and `sec-ch-ua*` headers replace the browser's. It does not solve
  CAPTCHAs, use proxies or rotate fingerprints.
- **No second identity.** A refused request is not retried under another one.
- **Defaults.** Starting the scheduler registers the enabled plans in
  [`services/scheduler/src/schedules/`](./services/scheduler/src/schedules): today
  Urbania, Adondevivir, Properati and Roomver every 24 hours, RoommatesPeru every 12 and Nexo
  Inmobiliario on Sundays, with at most 10 pages per search. The sale and Falabella plans run only
  if you enable them or run them by hand with `--execute-now`. On the Pi the scheduler ships with 1 replica
  and runs each enabled plan for sites that have a permission record. Every
  plan's jobs are rejected without a permission record.
- **Permission records.** Nothing is collected without a
  [permission record](#permission-records). extracto does not check `robots.txt` or a
  site's terms: check those yourself before you record a permission.

### Permission records

The Fetch API and the Spider Worker each need `PERMISSION_RECORDS_PATH`, the path of a
JSON file they read at every check, so a change applies without a restart. The Storage
Service reads the same file every minute to keep the
[permitted dates of each search](./services/storage-service/README.md#permitted-dates) in Turso;
it starts and stores without it.
[`permissions.example.json`](./permissions.example.json) is an invented example. Keep the
real file, and any agreement or contact detail, out of the repo.

| Field | Meaning |
|---|---|
| `source` | Host name, matched exactly (`www.example.com` is not `example.com`) |
| `collect` | Path prefixes that may be collected; `/` is the whole site |
| `startDate`, `endDate` | First and last day, `YYYY-MM-DD` in UTC |
| `withdrawnDate` | Optional. The record stops permitting from this day |
| `photos` | Optional, `true` or `false`. `true` when the owner agreed to showing their photos and keeping copies for some hours. Without it photos are off |
| `photoCopies` | Optional, `true` or `false`. `true` when the owner agreed to a copy stored while the home is on encaja. Off by default, and requires `"photos": true` on the same record |

- Each record counts on its own: to withdraw a source, mark every record it has.
- An unset path, a missing or invalid file, or an unknown field rejects every job.
- **Add `photos` ([#114](https://github.com/KKogaa/extracto/issues/114)) and `photoCopies`
  ([#148](https://github.com/KKogaa/extracto/issues/148)) to the real file only after the release
  that knows each field runs on the Pi.** Older releases refuse the whole file for a field they
  don't know, and that stops every collection. Before you roll back to one, take out any field it
  doesn't know (`photoCopies`, and `photos` for releases before #114). The example file already
  has both.
- Photos of a search are allowed while at least one current record that covers it has
  `"photos": true`. Stored copies are allowed while at least one current record that covers it has
  both `"photos": true` and `"photoCopies": true`. A permission to collect a site never includes
  its photos or stored copies.
- The API answers `403` with the reason. The worker checks again, and fails the job if a
  redirect, click, script or popup heads anywhere without permission, before the request
  is sent. No content from that job is saved.
- Only page navigations are checked. Images, scripts, frames and other requests a
  permitted page makes are not.
- **No record ships for any site, so every scheduled job is rejected** until you add one.
  The scheduler README lists
  [the host and paths each plan needs](./services/scheduler/README.md#permission-each-plan-needs).

### Homes for encaja

encaja reads its whole homes from Turso through the view `encaja_homes_v1` and its rooms and shared
homes through `encaja_rooms_v1`. Their columns and filtering rules are documented in
[`services/storage-service/README.md`](./services/storage-service/README.md#the-view-encaja-reads).

## Quick Start

### Prerequisites
- Node.js 24+, npm
- Redis (local install or Docker)
- For storage-service, a local libSQL file or a Turso database, set with
  `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, and a MongoDB, set with
  [`MONGODB_*`](./services/storage-service/README.md#configuration)

### Local development (per service)
```bash
cd services/<service>
cp .env.example .env   # configure Redis (and, for storage-service, the database)
npm install
npm run migrate        # storage-service only, creates the tables
npm run dev
```

### Docker
Each service has its own `Dockerfile`; run `docker build` from the service folder. Pull
requests build the images of the changed services for `linux/arm64` and smoke test them.

### Kubernetes
Each service has its manifests in `k8s/`. [`deploy/pi`](./deploy/pi) combines them with Redis
for a Raspberry Pi running k3s, where Flux applies each release. The setup, rollback and
everyday steps are in [`docs/DEPLOY.md`](./docs/DEPLOY.md).

## Tech Stack

- **Runtime:** Node.js 24 + TypeScript
- **Queue:** Redis + BullMQ
- **Scraping:** Playwright (full Chromium build, presented as desktop Chrome)
- **Database:** Turso (libSQL)
- **API:** Fastify
- **Infra:** Docker, Kubernetes (k3s), Flux

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm run build` and `npm test` for each service
whose folder changed (`fixtures/` changes also count for `storage-service`), and always
tests the shared type shapes in `contracts/`.

On `master` it always tests all four services. If everything passes, `publish` pushes the
missing images to GHCR for `linux/arm64` as `ghcr.io/kkogaa/extracto/<service>`, and
`release` commits the rendered manifests to branch `deploy`, one commit per release. Only
workflows write to `deploy`. Once the Pi is [set up](./docs/DEPLOY.md#one-time-setup), Flux
applies each release there. To go back, see [Rolling back](./docs/DEPLOY.md#rolling-back).

## Project Layout

```
extracto/
├── services/
│   ├── scheduler/         # cron scraping plans
│   ├── fetch-api/         # REST API + queue producer
│   ├── spider-worker/     # Playwright scraping worker
│   └── storage-service/   # queue consumer + extraction + Turso
├── deploy/                # what runs on the Pi, and its one-time setup
├── docs/                  # deployment guide, execution flow, per-service docs
├── contracts/             # shared type shape check
├── permissions.example.json  # invented permission records
├── fixtures/              # captured pages and payloads for offline extraction checks
├── .github/workflows/     # CI, releases and rollback
└── README.md              # (this file)
```

## License

[MIT](./LICENSE)
