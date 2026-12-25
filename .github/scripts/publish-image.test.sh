#!/usr/bin/env bash
set -euo pipefail

scripts=$(realpath "$(dirname "$0")")
source "$scripts/test-repo.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/bin" "$work/repo/services/scheduler/k8s"
cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "${*//$'\n'/ }" >>"$DOCKER_CALLS"
case "$1" in
  buildx)
    [[ $REGISTRY == published ]] && exit 0
    [[ $REGISTRY == missing ]] && echo "ERROR: $4: not found" >&2
    [[ $REGISTRY == refused ]] && echo "ERROR: 403 Forbidden" >&2
    exit 1
    ;;
  run) [[ $SMOKE == pass ]] ;;
esac
EOF
chmod +x "$work/bin/docker"
export PATH="$work/bin:$PATH" DOCKER_CALLS="$work/calls"

cd "$work/repo"
git init --quiet
touch services/scheduler/index.ts
commit_all 'add the scheduler'
code=$(git rev-parse --short=12 HEAD)
touch services/scheduler/k8s/deployment.yaml
commit_all 'change only its manifests'

expect_calls() {
  local name=$1 expected_status=$2 expected_calls=$3 status=0
  : >"$DOCKER_CALLS"
  REGISTRY=$4 SMOKE=$5 "$scripts/publish-image.sh" scheduler >/dev/null 2>&1 || status=$?
  expect_equal "$name" "$status $(cut -d ' ' -f 1 "$DOCKER_CALLS" | paste -sd ' ')" "$expected_status $expected_calls"
}

expect_equal 'the tag ignores commits that only change k8s/' \
  "$("$scripts/image-ref.sh" scheduler)" "ghcr.io/kkogaa/extracto/scheduler:$code"
expect_calls 'a missing tag or package is built, smoke tested and pushed' 0 'buildx build run push' missing pass
expect_equal 'the image is linked to the repo' \
  "$(grep -c '^build .*--label org.opencontainers.image.source=https://github.com/KKogaa/extracto ' "$DOCKER_CALLS")" 1
expect_calls 'a published tag is left alone' 0 'buildx' published pass
expect_calls 'an image that fails its smoke test is not pushed' 1 'buildx build run' missing fail
expect_calls 'a registry error does not count as a missing tag' 1 'buildx' refused pass
