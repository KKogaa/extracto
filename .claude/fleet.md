# Fleet config for extracto

Read this before working. It replaces the conversation history you don't have.

## Layout

Monorepo `KKogaa/extracto`, base branch `master`. Each service is a standalone npm project under `services/` (own `package.json`, lockfile, `Dockerfile`, `k8s/`); there are no npm workspaces.

| Service | Entry | What it does |
|---|---|---|
| `services/scheduler` | `src/index.ts` | node-cron plans in `src/schedules/*.json` → POST to fetch-api, with pagination |
| `services/fetch-api` | `src/index.ts` | Fastify; validates actions; `fetchQueue.add` (BullMQ, queue `fetch-queue`) |
| `services/spider-worker` | `src/worker.ts` | BullMQ Worker; Playwright runs the action list; returns `FetchResult` |
| `services/storage-service` | `src/index.ts` | Saves completed jobs' pages in MongoDB (`src/raw-pages/`), then processes them; product / real-estate extraction strategies; cleans and writes to Turso (`src/turso/`) |

Other folders: `docs/` (execution flow, extraction notes, `docs/<service>/` extra docs), `fixtures/` (captured pages and payloads), `.github/workflows/ci.yml`.

Job flow: scheduler → fetch-api → Redis → spider-worker → storage-service → MongoDB (raw page) → storage-service → Turso.

`Action`, `FetchJobData` and `FetchResult` types are **duplicated** in each service's `src/types/`. A change to one of them must be made in every service that has a copy.

## Conventions

- TypeScript, Node 24 in CI/Docker; `npm run build` = `tsc`. Tests use `node:test` through `tsx` (`npm test`, files in `test/`). scheduler and storage-service declare a `lint` script, but eslint is not installed and has no config, so it does not run.
- Logging is `console.*`; match the surrounding style unless the task is to change it.
- Strategies: `services/storage-service/src/services/extraction-strategies/` (products) and `real-estate-strategies/` (listings).

## Verification

- `npm ci && npm run build && npm test` in each changed service (run from `services/<name>`).
- After touching any `src/types/`: `npm ci && npm test` in `contracts/` (compares the copied job and result types, and checks that `permission-records.ts` is identical in fetch-api and spider-worker).
- Tests run without Redis or internet, on an in-memory or file libSQL database. The spider-worker tests need Playwright's Chromium (`npx playwright install chromium`). Property fixtures (`services/storage-service/test/fixtures/`) are invented; never copy captured pages into them.
- No-DB extraction check: `npx tsx src/test-extraction.ts` in `services/storage-service`. It reads `fixtures/products.json` and `fixtures/next_data.json`; the other fixtures (`falabella_page.html`, `falabella_result.json`, `job_7_result.json`, `scrape_request.json`) are in `fixtures/` too.
- Don't start Redis or the worker against real sites, and never connect to the real Turso database.

## Review checklist

- The spider-worker runs jobs concurrently (`QUEUE_CONCURRENCY`, default 5): watch for shared instance state across jobs.
- Payload shapes between hops (`FetchJobData` into the queue, `FetchResult` back out) must match in every service that has a copy.
- New env vars must be added to that service's `k8s/deployment.yaml`.
- Turso migrations apply to tables that already hold data: add a new migration, never edit an applied one.

## Deployment

`.github/workflows/ci.yml` builds and tests the services whose folder changed (path filters; all four on `master`), always runs `contracts/`, and sums everything up in the `ci` job. On a pull request, `image-check` also builds the arm64 image of each changed service and smoke tests it, and `manifests` checks `deploy/`. After a green `ci` on `master`, `publish` pushes the images to GHCR and `release` commits the rendered manifests to branch `deploy`. Only workflows write to `deploy` (`.github/workflows/rollback.yml` restores an earlier release). Once a human has done the one-time setup in `docs/DEPLOY.md` (#22), Flux applies that branch to the Pi, so every merge to `master` is a deploy. Agents never touch the Pi. Never push to `master` directly: work on a branch and open a PR.
