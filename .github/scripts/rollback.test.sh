#!/usr/bin/env bash
set -euo pipefail

scripts=$(realpath "$(dirname "$0")")
source "$scripts/test-repo.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git init --quiet --bare -b master "$work/origin"
git init --quiet -b master "$work/source"
cd "$work/source"
git remote add origin "$work/origin"
commit_all 'code'
master=$(git rev-parse HEAD)
git checkout --quiet --orphan deploy
mkdir release

add_release() {
  echo "$1" >release/manifests.yaml
  commit_all "release $1"
}

add_release one
first=$(git rev-parse HEAD)
add_release two
add_release three
git push --quiet origin master deploy

roll_back() {
  local status=0
  git clone --quiet "$work/origin" "$work/checkout"
  (cd "$work/checkout" && "$scripts/rollback.sh" "$1" >/dev/null 2>&1) || status=$?
  rm -rf "$work/checkout"
  echo "$status $(git -C "$work/origin" log -1 --format=%s deploy): $(git -C "$work/origin" show deploy:release/manifests.yaml)"
}

expect_equal 'a master commit is refused' "$(roll_back "$master")" '1 release three: three'
expect_equal 'an unknown name is refused' "$(roll_back nothing)" '1 release three: three'
expect_equal 'an empty input is refused' "$(roll_back '')" '1 release three: three'
expect_equal 'an option is refused' "$(roll_back --all)" '1 release three: three'
expect_equal 'HEAD~1 restores the release before the latest' "$(roll_back HEAD~1)" '0 rollback to release two: two'
expect_equal 'a commit restores that release' "$(roll_back "$first")" '0 rollback to release one: one'
expect_equal 'a rollback adds commits' "$(git -C "$work/origin" rev-list --count deploy)" 5
