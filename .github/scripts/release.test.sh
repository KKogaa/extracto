#!/usr/bin/env bash
set -euo pipefail

scripts=$(realpath "$(dirname "$0")")
source "$scripts/test-repo.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git init --quiet --bare "$work/origin"
git init --quiet -b master "$work/source"
cp -r --parents deploy services/*/k8s "$work/source"
cd "$work/source"
git remote add origin "$work/origin"
export GITHUB_OUTPUT="$work/output"

change_service() {
  echo "$1" >services/scheduler/index.ts
  commit_all "$1"
  git push --quiet origin master
}

release_commit() {
  : >"$GITHUB_OUTPUT"
  git clone --quiet "$work/origin" "$work/checkout"
  (cd "$work/checkout" && git checkout --quiet "$1" && "$scripts/release.sh" >/dev/null 2>&1)
  rm -rf "$work/checkout"
}

deploy_log() {
  git -C "$work/origin" log --reverse --format=%s deploy | paste -sd ' '
}

touch services/{fetch-api,spider-worker,storage-service}/index.ts
change_service 'first version'
first=$(git rev-parse HEAD)
release_commit "$first"
expect_equal 'the first release creates the branch' "$(deploy_log)" "release $first"
expect_equal 'a release outputs its deploy commit' \
  "$(cat "$GITHUB_OUTPUT")" "commit=$(git -C "$work/origin" rev-parse deploy)"
expect_equal 'the branch holds only the manifests' \
  "$(git -C "$work/origin" ls-tree -r --name-only deploy)" 'release/manifests.yaml'
expect_equal 'all four images have the tag of their last commit' \
  "$(git -C "$work/origin" show deploy:release/manifests.yaml | grep -c "image: ghcr.io/kkogaa/extracto/.*:${first:0:12}$")" 4

commit_all 'change nothing that is deployed'
git push --quiet origin master
release_commit "$(git rev-parse HEAD)"
expect_equal 'unchanged manifests add no commit' "$(deploy_log)" "release $first"
expect_equal 'unchanged manifests output no commit' "$(cat "$GITHUB_OUTPUT")" ''

change_service 'second version'
second=$(git rev-parse HEAD)
release_commit "$second"
expect_equal 'a change adds one commit' "$(deploy_log)" "release $first release $second"

release_commit "$first"
expect_equal 'an older run does not replace a newer release' "$(deploy_log)" "release $first release $second"
expect_equal 'an older run outputs no commit' "$(cat "$GITHUB_OUTPUT")" ''
