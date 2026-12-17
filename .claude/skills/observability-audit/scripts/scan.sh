#!/usr/bin/env bash
# Mechanical observability signals for the extracto services.
# Output is leads to verify, not findings.
set -uo pipefail

root="${1:-.}"
cd "$root" || exit 1

services=(extracto-*/)
src_grep() { grep -rnE "$1" --include='*.ts' "${services[@]/%/src}" 2>/dev/null | grep -v node_modules; }

section() { printf '\n== %s\n' "$1"; }

section "BullMQ job retention (0 = job gone before consumers can read it)"
grep -rnE -A2 'removeOn(Complete|Fail)' --include='*.ts' "${services[@]/%/src}" 2>/dev/null || echo "(none)"

section "QueueEvents listeners (fire-and-forget; lost if listener is down)"
src_grep 'new QueueEvents|queueEvents\.on\(' || echo "(none)"

section "Lookups that depend on retained jobs"
src_grep '\.getJob\(' || echo "(none)"

section "catch blocks that only log (check whether failure is surfaced)"
src_grep 'catch' | while IFS=: read -r file line _; do
  body=$(sed -n "$((line+1)),$((line+4))p" "$file")
  if echo "$body" | grep -qE 'console\.(error|log|warn)' && ! echo "$body" | grep -qE 'throw|reject|process\.exit|metrics?\.|\.inc\(|moveToFailed'; then
    echo "$file:$line"
  fi
done

section "Process-level handlers"
for s in "${services[@]}"; do
  s=${s%/}
  ur=$(grep -rlE 'unhandledRejection|uncaughtException' "$s/src" 2>/dev/null | head -1)
  echo "$s: ${ur:-NO unhandledRejection/uncaughtException handler}"
done

section "Logging style per service (console.* vs structured logger)"
for s in "${services[@]}"; do
  s=${s%/}
  c=$(grep -rcE 'console\.(log|error|warn|info|debug)' --include='*.ts' "$s/src" 2>/dev/null | awk -F: '{n+=$2} END{print n+0}')
  d=$(grep -rc '\[DEBUG\]' --include='*.ts' "$s/src" 2>/dev/null | awk -F: '{n+=$2} END{print n+0}')
  l=$(grep -lE '"(pino|winston|bunyan)"' "$s/package.json" 2>/dev/null >/dev/null && echo yes || echo no)
  echo "$s: console.*=$c [DEBUG]=$d structured-logger-dep=$l"
done

section "Metrics / tracing libraries and endpoints"
grep -nE '"(prom-client|@opentelemetry/[^"]+|fastify-metrics|@sentry/[^"]+)"' extracto-*/package.json || echo "(no metrics/tracing deps)"
src_grep "'/metrics'|\"/metrics\"" || echo "(no /metrics route)"

section "Health endpoints (do they check dependencies?)"
grep -rnE -A3 "'/health'|'/ready'" --include='*.ts' "${services[@]/%/src}" 2>/dev/null || echo "(none)"

section "k8s probes per deployment"
for f in extracto-*/k8s/deployment.yaml; do
  lp=$(grep -c livenessProbe "$f"); rp=$(grep -c readinessProbe "$f")
  echo "$f: liveness=$lp readiness=$rp"
done

section "Job ID usage (correlation: BullMQ job.id vs data.jobId)"
src_grep 'jobId' | grep -vE '^\s*//' | awk -F: '{print $1}' | sort | uniq -c

section "Possible secrets or large payloads in logs"
src_grep 'console\.[a-z]+\(.*(uri|URI|password|cookie|html|extractedData|returnvalue)' || echo "(none found)"
