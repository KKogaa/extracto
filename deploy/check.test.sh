#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
copies=$(mktemp -d)
trap 'rm -rf "$copies"' EXIT

add_resource() {
  sed -i '/^resources:/a - extra.yaml' "deploy/$1/kustomization.yaml"
  printf 'apiVersion: %s\nkind: %s\nmetadata:\n  name: extra\n' "$2" "$3" >"deploy/$1/extra.yaml"
}

expect_failure() {
  local message=$1 copy output
  shift
  copy=$(mktemp -d -p "$copies")
  cp -r --parents deploy services/*/k8s "$copy"
  (cd "$copy" && "$@")
  if output=$("$copy/deploy/check.sh" 2>&1); then
    echo "not detected: $message" >&2
    exit 1
  fi
  if ! grep -qF -- "$message" <<<"$output"; then
    printf 'expected: %s\ngot: %s\n' "$message" "$output" >&2
    exit 1
  fi
  echo "ok: $message"
}

expect_failure 'Deployment/extracto-scheduler: must have 0 replicas' \
  sed -i 's/replicas: 0/replicas: 1/' services/scheduler/k8s/deployment.yaml
expect_failure 'Secret/extra: Secret is not allowed' add_resource pi v1 Secret
expect_failure 'Ingress/extra: Ingress is not allowed' add_resource pi networking.k8s.io/v1 Ingress
expect_failure 'Namespace is not allowed' add_resource pi v1 Namespace
expect_failure 'StatefulSet/redis: image "redis" needs a tag other than latest' \
  sed -i 's/image: redis:.*/image: redis/' deploy/pi/redis.yaml
expect_failure 'StatefulSet/redis: image "redis:latest" needs a tag other than latest' \
  sed -i 's/image: redis:.*/image: redis:latest/' deploy/pi/redis.yaml
expect_failure 'StatefulSet/redis: is not pinned to the node raspberrypi' \
  sed -i 's/Deployment|StatefulSet/Deployment/' deploy/pi/kustomization.yaml
expect_failure 'deploy/bootstrap: Secret is not allowed' add_resource bootstrap v1 Secret
expect_failure 'missing.yaml' sed -i '/^resources:/a - missing.yaml' deploy/bootstrap/kustomization.yaml
