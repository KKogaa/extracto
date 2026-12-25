#!/usr/bin/env bash
set -euo pipefail

scripts=$(realpath "$(dirname "$0")")
sha=$(git rev-parse HEAD)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for path in services/*/; do
  image=$("$scripts/image-ref.sh" "$(basename "$path")")
  (cd deploy/pi && kustomize edit set image "$image")
done
kustomize build deploy/pi >"$work/manifests.yaml"

if git rev-parse --verify --quiet origin/deploy >/dev/null; then
  released=$(git log -1 --format=%s --grep='^release ' origin/deploy)
  released=${released#release }
  if [[ $released != "$sha" ]] && git merge-base --is-ancestor "$sha" "$released"; then
    echo "$released is newer and already released"
    exit 0
  fi
  git worktree add --quiet -B deploy "$work/deploy" origin/deploy
else
  git worktree add --quiet --orphan -b deploy "$work/deploy"
fi

cd "$work/deploy"
mkdir -p release
cp "$work/manifests.yaml" release/manifests.yaml
git add release/manifests.yaml
if git diff --cached --quiet; then
  echo "The manifests did not change"
  exit 0
fi
git commit --quiet -m "release $sha"
git push origin deploy
echo "commit=$(git rev-parse HEAD)" >>"$GITHUB_OUTPUT"
