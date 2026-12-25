#!/usr/bin/env bash
set -euo pipefail

service=$1
scripts=$(dirname "$0")
image=$("$scripts/image-ref.sh" "$service")

if found=$(docker buildx imagetools inspect "$image" 2>&1); then
  echo "$image is already published"
  exit 0
fi
if [[ $found != *"$image: not found"* ]]; then
  echo "$found" >&2
  exit 1
fi

docker build -t "$image" \
  --label org.opencontainers.image.source=https://github.com/KKogaa/extracto \
  "services/$service"
"$scripts/smoke-image.sh" "$service" "$image"
docker push "$image"
