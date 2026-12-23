# Extracto Spider Worker

Headless-browser worker that consumes scraping jobs from the Redis queue and
executes them with **Playwright**. It supports two modes:

1. **Simple fetch** — load a URL and return HTML (+ optional screenshot).
2. **Action-based workflow** — run a sequence of steps (navigate, click, fill, wait,
   extract text/attributes, screenshot, etc.) for complex scraping such as logins,
   search flows and infinite scroll.

This is the execution engine of the Extracto scraping system.

```
Redis Queue (fetch-queue)  ──►  Spider Worker  ──►  result (HTML + extractedData)
                                  (Playwright)
```

## Features

- **Playwright + Chromium** with an open identity: the browser's own user agent
  plus `extracto/<version>`, with no disguise of automation. A job's `User-Agent` and `sec-ch-ua*` headers
  are ignored
- **Action workflows** — declarative JSON sequence of browser actions
- **Data extraction** — `saveTo` captures text, attributes, HTML or screenshots per step
- **Configurable concurrency** — process N jobs in parallel per worker instance
- **Graceful shutdown** — drains on `SIGTERM`/`SIGINT`
- **Lightweight queue producer** — no HTTP server, runs as a background worker

## Available Actions

| Category | Actions |
|---|---|
| Navigation | `navigate`, `waitForNavigation` |
| Input | `type`, `fill`, `select` |
| Click | `click`, `check`, `uncheck` |
| Wait | `waitForSelector`, `waitForTimeout` |
| Extraction | `getContent`, `getText`, `getAttribute`, `evaluate`, `screenshot` |
| Other | `hover`, `press`, `scroll`, `setCookies` |

Full reference with parameters and examples: see [`ACTIONS.md`](../../docs/spider-worker/ACTIONS.md).

## Installation

```bash
npm install
npx playwright install chromium   # install browser binaries
```

## Configuration

Copy `.env.example` to `.env`:

```env
REDIS_HOST=localhost
REDIS_PORT=6379
NODE_ENV=development
QUEUE_CONCURRENCY=5
```

For k3s, use the internal or NodePort Redis host (see `.env.example` for the three options).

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

Two Dockerfiles are provided:

- `Dockerfile` — image containing Playwright + browser dependencies (used for
  reference / standalone builds, ~1.4GB)
- `Dockerfile.worker` — a second copy of that build. Nothing is deployed from it

> Neither image builds yet: both Dockerfiles install production dependencies only, so
> `tsc` is missing at `npm run build`.

```bash
docker build -t extracto-spider-worker -f Dockerfile.worker .
```

## How It Works

`worker.ts` creates a BullMQ `Worker` on the `fetch-queue` queue and spawns a
single Chromium browser instance. Each job is processed by `FetchService`:

- If `actions` are provided → runs them through `ActionExecutor` and returns the
  final HTML plus all data captured via `saveTo` (`extractedData`).
- Otherwise → simple fetch: navigates, optionally waits for a selector, captures
  HTML/screenshot.

The returned `FetchResult` is picked up by the
[storage service](../storage-service), which persists it and extracts
products / real-estate listings from `extractedData`.

### Result shape

```jsonc
{
  "jobId": "123",
  "url": "https://final-url.com",
  "html": "<html>...</html>",
  "fetchedAt": "2026-01-01T00:00:00.000Z",
  "actionResults": [ { "success": true, "action": { "type": "navigate" }, "duration": 1234 } ],
  "extractedData": { "productData": { ... }, "price": "$99.99" }
}
```

## Scaling

Workers are stateless and horizontally scalable — just run more replicas:

```bash
# docker-compose
docker-compose up -d --scale worker=5

# kubernetes
kubectl scale deployment -n extracto spider-worker --replicas=5
```

Each worker honors `QUEUE_CONCURRENCY` for in-process parallelism.

## Project Structure

```
extracto-spider-worker/
├── src/
│   ├── config/                       # env-driven config
│   ├── services/
│   │   ├── fetch.service.ts          # Playwright orchestration (simple + actions)
│   │   └── action-executor.service.ts # runs the action sequence
│   ├── types/
│   │   ├── actions.ts                # action + result types
│   │   └── index.ts                  # FetchJobData / FetchResult
│   └── worker.ts                     # BullMQ worker entry point
├── examples/                         # sample action workflows
├── Dockerfile / Dockerfile.worker
└── k8s/                              # deployment manifests
```

## Related Projects

- [extracto-fetch-api](../fetch-api) — produces the jobs this worker consumes
- [extracto-storage-service](../storage-service) — consumes this worker's results

## License

[MIT](../../LICENSE)
