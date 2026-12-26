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
    L -->|Yes| M[Record the page, judge the collection when all its pages are in]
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

The scheduler tags every page of a run with its `collection`: the search, the start time, the
page and the number of pages. Fetch API checks the tag and the job carries it to Storage
Service, which also records the pages of failed jobs. Links are delisted only by
[complete collections](../services/storage-service/README.md#when-a-link-is-delisted).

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
