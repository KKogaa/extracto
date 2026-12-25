---
name: observability-audit
description: Audit the extracto services (scheduler, fetch-api, spider-worker, storage-service) for observability gaps - jobs or results that can be lost or fail silently, swallowed errors, unstructured logging, missing metrics, weak health/readiness probes, no correlation ID across scheduler → API → Redis → worker → storage, and missing alert signals such as extraction yield per site. Use this whenever the user asks about observability, monitoring, logging, metrics, alerting, tracing, "why didn't I notice X failed", silent failures, lost jobs, or wants a health/readiness review of extracto, even if they don't say "audit".
context: fork
agent: Explore
---

# Extracto observability audit

The goal is to answer one question for the owner: **if something breaks in production, will I find out, and can I tell where?** Report gaps that would hide a real failure, not style nits.

The audit is read-only. Don't edit files; report findings with `file:line` references and a concrete fix for each.

## 1. Map the pipeline

A job flows through these hops. Every hop is a place where a failure can disappear:

1. `extracto-scheduler`: cron fires → `executor.service.ts` → HTTP POST to fetch-api
2. `extracto-fetch-api`: validates → `fetchQueue.add` (BullMQ / Redis)
3. `extracto-spider-worker`: `Worker` consumes → Playwright actions → returns `FetchResult`
4. `extracto-storage-service`: reads completed jobs → product/real-estate extraction → cleaning → Turso writes → `job_outcome` log line
5. Periodic jobs: the storage stats interval and the stale-listing sweep

Read each service's `src/` and `k8s/` before judging; the code is small. If the layout has changed since this skill was written, map the actual flow first and audit that.

## 2. Run the scanner

```bash
bash .claude/skills/observability-audit/scripts/scan.sh .
```

It greps for the mechanical signals (catch blocks that only log, `console.*` counts, BullMQ retention settings, `QueueEvents` usage, probes, metrics endpoints). Treat its output as leads: confirm each one by reading the code around it, because a grep hit isn't a finding until you know the failure actually goes unnoticed.

## 3. Check each category

For each category, trace a concrete failure scenario through the code and decide whether anyone would notice it.

### A. Lost or silent failures (highest priority)
- **Job retention vs. consumers:** if the worker sets `removeOnComplete`/`removeOnFail` to `0`, anything that later calls `queue.getJob(id)` (storage's `failed` handler, the API's `GET /job/:id`) gets `null`. Check whether every failed job is logged.
- **Event-based handoff:** `QueueEvents` listeners are fire-and-forget. If storage is down or restarting when a job completes, is the result lost? Is there a retry or dead-letter path?
- **Swallowed errors:** `catch` blocks that only `console.error` and continue. These include extraction/upsert in the queue listener, `submitScrapeJob` returning `{success:false}`, and scheduler runs that log `❌` and return. Say who would ever see each one.
- **Partial success:** an action that fails while the job still reports success (`action-executor` continues on failure), or an extraction that yields 0 items and only logs a warning.
- **Process-level:** missing `unhandledRejection`/`uncaughtException` handlers; `setInterval` callbacks without error handling; shutdown paths that skip closing a client.

### B. Logging
- Structured logs (JSON with level, service, jobId) or free-text `console.log` with emoji? Fastify ships pino, so is it used outside the API?
- Is the log level configurable per environment? Are `[DEBUG]` lines always on in production?
- Do logs dump large payloads (HTML, `extractedData`) or secrets (Turso token, cookies from `setCookies` actions)?

### C. Correlation / tracing
- Is one ID carried end to end? Note the two IDs: BullMQ's `job.id` and the custom `data.jobId` (`job-<ts>-<rand>`). Check which one each service logs and stores. Can you get from a scheduler run to its log lines and Turso rows?
- Is there a schedule-run ID linking the many pages of one paginated run?

### D. Metrics
- Is there any `/metrics` endpoint or metrics client (prom-client, OpenTelemetry)? If not, list the minimum set worth exposing:
  - queue depth by state (waiting/active/failed)
  - job duration and failures per domain
  - pages submitted vs. failed per schedule run
  - **extraction yield per site** (items extracted per job; 0 is the key signal that a site changed its markup)
  - upsert inserted/updated/errors
  - listings delisted per sweep
- Note where today's stats exist only as 30-second `console.log` dumps.

### E. Health and readiness
- Do `/health` endpoints check dependencies (Redis ping, database query, browser alive), or just return `ok`?
- Which k8s deployments have liveness/readiness probes at all? Workers and storage have no HTTP server, so how would k8s know they're stuck (wedged browser, dropped Redis connection)?
- Does the scheduler expose whether the last run of each schedule succeeded and when?

### F. Alerting signals
For each failure mode above, name the signal that should page or notify, e.g. "Falabella yield = 0 for 2 consecutive runs", "failed jobs > N/h", "no completed job in 13h for a 12h schedule", "stale sweep delisted > X% of active listings". Note whether any such signal can be computed today.

## 4. Report

Use this structure so audits can be compared over time:

```markdown
# Extracto observability audit, <date>

## Summary
<2-4 sentences: overall state and the single most important gap>

## Findings
| # | Severity | Category | Location | What goes unnoticed | Fix |
|---|---|---|---|---|---|
| 1 | Critical | Lost failure | extracto-spider-worker/src/worker.ts:33 | ... | ... |

## Minimum viable observability
<ordered list of the few changes that close most gaps>

## Alert rules to add
<signal → threshold → why>
```

Severity guide:
- **Critical:** data or failures are lost and nobody can find out.
- **High:** a failure is only visible in unstructured logs someone has to read.
- **Medium:** it's detectable, but slow to diagnose (no correlation, no per-site breakdown).
- **Low:** polish.

Keep the table to real findings and merge duplicates across services into one row with several locations.
