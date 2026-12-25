#!/usr/bin/env bash
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

fail() {
  echo "$1" >&2
  exit 1
}

expect_equal() {
  [[ $2 == "$3" ]] || fail "$1: expected \"$3\", got \"$2\""
  echo "ok: $1"
}

commit_all() {
  git add -A
  git commit --quiet --allow-empty -m "$1"
}
