# How a finished job is processed

```mermaid
graph TD
    A[Spider Worker finishes a job] --> B[Completed job in Redis]
    B --> N[Page saved in MongoDB as waiting]
    N --> K[Job removed from Redis]
    K --> C[Storage Service reads the oldest waiting page]
    C --> D{Property domain?}
    D -->|Yes| E[Property parser reads the HTML]
    D -->|No| F[Product strategy reads extractedData]
    E --> G[Clean and deduplicate]
    F --> G
    G --> H{Any records?}
    H -->|Yes| I[Save to Turso]
    H -->|No| J[job_outcome log line]
    I --> J
    J --> L{Property page of a collection?}
    L -->|Yes| M[Record the page; stop and judge when the run ends, else POST next page]
    L -->|No| O[The page's record gets its outcome]
    M --> O
```

## Trigger

`queue-listener.service.ts` asks `queue-drainer.ts` to save the completed jobs' pages in MongoDB on
each `completed` event, and it also does so once a minute. If MongoDB can't be written, the job
stays in the queue and is tried again.

Each saved page wakes `page-processor.ts`, which also runs once a minute. It takes the waiting pages
oldest first, one at a time, and `job-outcome.service.ts` handles each one. If Turso can't be
written, the page stays `waiting` and is tried again.
[What waits where](../services/storage-service/README.md#what-waits-where) lists each case.

## Product extraction

For products, the job must include the page's product JSON in `extractedData`, for example
with a `getText` action on `#__NEXT_DATA__` saved to `productData`. `ProductExtractorService`
tries each strategy's `canHandle()` and falls back to `GenericStrategy`.

A product is identified by `(domain, product_id)`, so collecting it again updates its row,
and a price row is added only when the price changes.

## Collections

The scheduler submits each search's first page tagged with its `collection` and carrying the
remaining pages in `nextPages`. Fetch API checks both tags and the job carries them to Storage
Service, which records each page (including failed jobs), stops as soon as the search reaches its
end, and otherwise posts the next page to Fetch API. Links are delisted only by
[complete collections](../services/storage-service/README.md#when-a-link-is-delisted).
Runs still `open` after 24 hours are closed as `incomplete` by an hourly sweep.

## Advert pages

For sites with a plan in `services/storage-service/src/advert-pages/plans/`, `advert-page-loop.ts`
checks every minute whether the site is `proving` or `running`, the raw store has room, and a
permission record has `"photos": true` covering the site's advert path. When no advert request is
unanswered and the site is within its pace and daily limit, it records the request in Turso and
posts one job tagged with `advert: { id, requestedAt }` to Fetch API.

Completed advert jobs are saved to MongoDB and routed by `page-processor.ts` to
`advert-page.service.ts` (never `job-outcome.service.ts`). Status 401/403/429, a login redirect, a
challenge/password/captcha mark on an unrecognised page, or three unrecognised pages in a row stop
the site in Turso until `advert-pages-cli.js start <domain>` is run. Each page logs one
`advert_page` JSON line with a fixed outcome word and no URL, page text, or raw error message.

## Log output

```
Job job-1 removed from queue
{"event":"job_outcome","jobId":"job-1","url":"https://shop.example.org/phones","state":"completed","reason":null,"statusCode":200,"saved":48,"rejections":[]}
```

## Testing without a database

```bash
cd services/storage-service
npx tsx src/test-extraction.ts
```

The tables, the merge rule and where to see failures are in the
[storage-service README](../services/storage-service/README.md).
