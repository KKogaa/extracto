#!/usr/bin/env bash
set -euo pipefail

service=$1
image=$2

remove_container() {
  local status=$?
  if ((status != 0)); then
    docker logs "$container" >&2
  fi
  docker rm -f "$container" >/dev/null
}

case "$service" in
  fetch-api)
    container=$(docker run -d -p 127.0.0.1::3000 "$image")
    trap remove_container EXIT
    address=$(docker port "$container" 3000/tcp)
    curl -fsS --retry 15 --retry-delay 1 --retry-all-errors "http://$address/health"
    ;;
  spider-worker)
    docker run --rm --network none "$image" node -e '
      const { FetchService } = require("./dist/services/fetch.service");
      const service = new FetchService("");
      service.initialize().then(() => service.close());
    '
    ;;
  scheduler)
    docker run --rm --network none "$image" sh -ec '
      test -f dist/index.js
      ls "$SCHEDULES_DIR"/*.json
      npm ls --omit=dev
    '
    ;;
  storage-service)
    docker run --rm --network none "$image" sh -ec '
      test -f dist/index.js
      test -f dist/photo-copier.js
      npm ls --omit=dev
    '
    docker run --rm --network none "$image" node -e '
      const { createClient } = require("@libsql/client");
      createClient({ url: ":memory:" }).execute("SELECT 1").then(({ rows }) => {
        if (rows[0][0] !== 1) process.exit(1);
      });
    '
    docker run --rm --network none "$image" node -e '
      const pixel = { width: 1, height: 1, channels: 3, background: "teal" };
      require("sharp")({ create: pixel }).webp().toBuffer();
    '
    ;;
  *)
    echo "No smoke test for $service" >&2
    exit 1
    ;;
esac
