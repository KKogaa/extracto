# How a finished job is processed

```mermaid
graph TD
    A[Spider Worker finishes a job] --> B[Completed job in Redis]
    B --> C[Storage Service reads it]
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
    L -->|No| K[Job removed from Redis]
    M --> K
```

## Trigger

`queue-listener.service.ts` asks `queue-drainer.ts` to store the completed jobs on each
`completed` event, and it also does so once a minute. `job-outcome.service.ts` handles each
job. If Turso can't be written, the job stays in the queue and is tried again.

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
{"event":"job_outcome","jobId":"job-1","url":"https://shop.example.org/phones","state":"completed","reason":null,"statusCode":200,"saved":48,"rejections":[]}
Job 1 removed from queue
```

## Testing without a database

```bash
cd services/storage-service
npx tsx src/test-extraction.ts
```

The tables, the merge rule and where to see failures are in the
[storage-service README](../services/storage-service/README.md).
