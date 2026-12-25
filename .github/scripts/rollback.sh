#!/usr/bin/env bash
set -euo pipefail

release=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git worktree add --quiet -B deploy "$work/deploy" origin/deploy
cd "$work/deploy"

if ! commit=$(git rev-parse --verify --quiet --end-of-options "$release^{commit}") ||
  ! git merge-base --is-ancestor "$commit" HEAD; then
  echo "\"$release\" is not a commit in the history of deploy" >&2
  exit 1
fi

subject=$(git log -1 --format=%s "$commit")
git checkout --quiet "$commit" -- release/manifests.yaml
git commit -m "rollback to ${subject#rollback to }"
git push origin deploy
