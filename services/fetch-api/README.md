# Extracto Fetch API

A lightweight Fastify-based REST API for managing web scraping jobs. This service accepts scraping requests, validates them, and enqueues them for processing by worker instances.

## Features

- **RESTful API** - Submit and track scraping jobs
- **Action Validation** - Validate action-based workflows before queueing
- **Job Management** - Track job status and retrieve results
- **Queue Statistics** - Monitor queue health and metrics
- **Lightweight** - No Playwright dependencies, fast startup

## Architecture

This is the API layer of the Extracto scraping system:

```
Client → [Fetch API] → Redis Queue → [Spider Workers] → Results
```

- **Fetch API** (this project): Accepts requests, validates, enqueues jobs
- **Spider Workers**: Consumes jobs, executes scraping with Playwright
- **Redis**: Message broker for job queue

## Installation

```bash
npm install
```

## Configuration

Copy `.env.example` to `.env` and configure:

```env
PORT=3000
REDIS_HOST=localhost
REDIS_PORT=6379
NODE_ENV=development
```

## Development

Start the API server:

```bash
npm run dev
```

## Production

Build and start:

```bash
npm run build
npm start
```

## API Endpoints

### Submit Scraping Job

The URL and every `navigate` URL need a
[permission record](../../README.md#permission-records); otherwise the answer is `403`
with the reason.

```bash
POST /fetch
Content-Type: application/json

{
  "url": "https://example.com",
  "actions": [
    { "type": "navigate", "url": "https://example.com" },
    { "type": "screenshot", "saveTo": "screenshot" }
  ]
}
```

Response:
```json
{
  "jobId": "1",
  "status": "queued",
  "url": "https://example.com",
  "actionsCount": 2
}
```

`collection` is optional. It says which run of a search the page belongs to, and the
[storage service](../storage-service/README.md#when-a-link-is-delisted) uses it to delist
listings. A wrong field is answered with `400`.

```json
"collection": {
  "search": "https://example.com/search",
  "startedAt": "2026-01-02T03:04:05.000Z",
  "page": 1,
  "pages": 20,
  "pageParam": "page"
}
```

The job's id is made from `search`, `startedAt` and `page`, and the same page of a run is
accepted once in 24 hours. Submitted again, it adds nothing, even after its job left Redis: the
answer is `200` with the same `jobId` and `"status": "already_submitted"`.

A page that times out while loading is tried again after 60 seconds, at most twice more. No
other failure is retried, and a refusal never is.

- `search`: a URL on the same host as `url`
- `startedAt`: when the run started, the same for all its pages, not in the future
- `page`, `pages`: this page's number, and how many pages the run submits
- `pageParam`: if the search has pages, the page's query parameter, or the path of a page with
  `{{page}}` for its number

`nextPages` is optional. It carries the remaining pages of the same search so the storage service
can post them one after the other while the search continues. It must be an array and requires
`collection` (otherwise `400`). An empty `nextPages` is omitted from the queued job. Each page in
`nextPages` is validated and checked for permission when it is posted to `POST /fetch`.

### Check Job Status

```bash
GET /job/:jobId
```

Response:
```json
{
  "jobId": "1",
  "state": "completed",
  "progress": 100,
  "data": { ... },
  "returnvalue": {
    "html": "...",
    "screenshot": "base64...",
    "extractedData": { ... }
  }
}
```

### Queue Statistics

```bash
GET /queue/stats
```

Response:
```json
{
  "waiting": 5,
  "active": 2,
  "completed": 100,
  "failed": 3
}
```

### Health Check

```bash
GET /health
```

Response:
```json
{
  "status": "ok",
  "timestamp": "2024-01-01T00:00:00.000Z"
}
```

## Docker

Build the image:

```bash
docker build -t extracto-fetch-api .
```

Run:

```bash
docker run -p 3000:3000 \
  -e REDIS_HOST=redis \
  -e REDIS_PORT=6379 \
  extracto-fetch-api
```

## Related Projects

- [extracto-spider-worker](../spider-worker) - Worker service that processes scraping jobs

## License

[MIT](../../LICENSE)
