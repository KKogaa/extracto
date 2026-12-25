#!/usr/bin/env bash
set -euo pipefail

commit=$1
url=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/commit/$commit

release_state() {
  curl -fsS --max-time 20 --retry 5 --retry-all-errors \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    "$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/commits/$commit/status" | jq -r .state
}

for _ in {1..40}; do
  sleep 30
  state=$(release_state)
  case $state in
    success)
      echo "The Pi runs this release: $url"
      exit 0
      ;;
    failure)
      echo "::error::The release failed on the Pi: $url"
      exit 1
      ;;
  esac
done

echo "::error::The Pi did not answer within 20 minutes: $url"
exit 1
