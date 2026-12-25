#!/usr/bin/env bash
set -euo pipefail

service=$1
tag=$(git log -1 --format=%h --abbrev=12 -- "services/$service" ":!services/$service/k8s")
echo "ghcr.io/kkogaa/extracto-$service:${tag:?no commit touches services/$service}"
