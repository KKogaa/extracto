# Extracto

A distributed web scraping platform that crawls e-commerce and real-estate websites,
extracts structured data (products with price history, property listings), and
stores the clean records in Turso. Built as a set of small, independently deployable
microservices coordinated through a Redis job queue. All four services live in this
monorepo under `services/`.

## What It Does

- **Collects pages** — headless Chromium workers (Playwright) run configurable action
  workflows (navigate, click, fill, wait, extract, screenshot).
- **Runs on a schedule** — cron-driven plans with pagination, batches and a pause
  between batches.
- **Extracts structured data** — parsers for the [supported sites](#supported-sites)
  normalize products and listings into a common schema.
- **Tracks history** — products and homes keep their real price changes; homes are
  delisted when all their links stop appearing in crawls.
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
                                        └─────────────────┘       └───────┘
```

### Data flow

1. **Scheduler** fires a cron plan (or a client hits the **Fetch API** directly).
2. **Fetch API** validates the request and pushes a job onto the Redis queue.
3. **Spider Worker** picks up the job, runs the Playwright action sequence, and
   returns HTML + extracted data.
4. **Storage Service** reads finished jobs, picks product or property extraction from
   the URL's domain, cleans the records and stores only those in Turso.

### Job outcomes

Each job ends in one `job_outcome` log line with a `state`, and a `reason` when it is
`failed` or `needs_review`. Outcomes are not stored in the database.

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
| [`storage-service`](./services/storage-service) | Extracts, cleans and stores products / real-estate listings | Turso, BullMQ |

Each service ships its own `Dockerfile` and `k8s/` manifests. See each service's
`README.md` for details.

## Supported Sites

A site is supported when extracto has a parser for it.

**Product sites**
- Falabella (`falabella.com.pe`): parses the Next.js `__NEXT_DATA__` JSON. Its
  schedule is **on by default**.

**Property portals**
- `urbania.pe` and `adondevivir.com`: read from their posting cards. The Urbania schedule
  is **off by default** (`"enabled": false`).
- `properati.com.pe` and `nexoinmobiliario.pe`: read only from schema.org structured data.
- `roommatesperu.com` and `roomver.com`: read from a listing's page. Both are
  [off](./services/storage-service/README.md#sources-that-are-off).

Live collection is **unproven**: the property parsers are tested only with invented pages.

For any other product site, a generic fallback picks up common JSON shapes from the data
a job captures. It is best effort, not site support. Property extraction has no fallback.

To add a site, register a new extraction strategy. See
[`docs/storage-service/PRODUCT_EXTRACTION.md`](./docs/storage-service/PRODUCT_EXTRACTION.md).
[How rooms are told apart from whole homes](./services/storage-service/README.md#rooms-and-whole-homes)
and [the rule for merging homes](./services/storage-service/README.md#merging-homes) are in the
storage-service README.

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
  [permission record](#permission-records). extracto does not check a site's
  terms: check those yourself before you record a permission.
- **robots.txt.** A permitted page is collected only if the site's
  [`robots.txt`](#robotstxt) allows it too, at the pace it asks for.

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
| `robotsExceptions` | Optional. Path prefixes the owner agreed to although `robots.txt` disallows them. They count only where the same record's `collect` covers the path |

- Each record counts on its own: to withdraw a source, mark every record it has.
- An unset path, a missing or invalid file, or an unknown field rejects every job.
- The API answers `403` with the reason. The worker checks again, and fails the job if a
  redirect, click, script or popup heads anywhere without permission, before the request
  is sent. No content from that job is saved.
- Only page navigations are checked. Images, scripts, frames and other requests a
  permitted page makes are not.
- **No record ships for Falabella or Urbania, so their jobs are rejected** until you add
  one.

### robots.txt

After the permission check, the Spider Worker reads `/robots.txt` of the site and follows
the rules for `extracto`, or those for `*` if none name it. A refused job fails with the
reason, in `GET /job/:jobId` and in the logs, and no content from it is saved. The API does
not read `robots.txt`, so it still queues the job.

| Answer to `/robots.txt` | Result |
|---|---|
| `200`, `text/plain`, up to 512 KiB | Its rules apply |
| `404` or `410` | The site has no rules |
| Any other status or content type, a larger file, no answer in 10 seconds, a network error | Nothing is collected from the site |
| A redirect on the same host name, up to 5 | Followed |
| A redirect to another host name | Nothing is collected from the site |

- The rules are kept for 1 hour, so a change can take that long to apply. A failed read is
  tried again after 1 minute.
- `Crawl-delay` is respected between page requests to the same host name, across jobs. A
  delay over 60 seconds refuses the job.
- Use final URLs in jobs: a redirect is a page request too, so it waits for the delay again
  and can time out.
- `robotsExceptions` lifts a `Disallow` only. An unreadable `robots.txt` and the crawl
  delay still apply.
- As with permissions, only page navigations are checked.

## Quick Start

### Prerequisites
- Node.js 24+, npm
- Redis (local install or Docker)
- For storage-service, a local libSQL file or a Turso database, set with
  `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`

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
- **Scraping:** Playwright (Chromium)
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
