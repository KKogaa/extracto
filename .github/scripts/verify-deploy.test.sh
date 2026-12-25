#!/usr/bin/env bash
set -euo pipefail

scripts=$(realpath "$(dirname "$0")")
source "$scripts/test-repo.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/bin"
cat >"$work/bin/sleep" <<'EOF'
#!/usr/bin/env bash
echo "$1" >>"$SLEEPS"
EOF
cat >"$work/bin/curl" <<'EOF'
#!/usr/bin/env bash
echo "${*: -1}" >>"$REQUESTS"
answer=$(sed -n "$(wc -l <"$REQUESTS")p" "$ANSWERS")
[[ $answer != unreachable ]] || exit 22
echo "{\"state\":\"${answer:-pending}\"}"
EOF
chmod +x "$work/bin/sleep" "$work/bin/curl"
export PATH="$work/bin:$PATH" SLEEPS="$work/sleeps" REQUESTS="$work/requests" ANSWERS="$work/answers"
export GITHUB_SERVER_URL=https://github.test GITHUB_API_URL=https://api.github.test
export GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=fake

commit=0123456789abcdef0123456789abcdef01234567
link=https://github.test/owner/repo/commit/$commit

verify() {
  local status=0 output
  : >"$SLEEPS"
  : >"$REQUESTS"
  printf '%s\n' "$@" >"$ANSWERS"
  output=$("$scripts/verify-deploy.sh" "$commit") || status=$?
  echo "$status $output"
}

expect_equal 'success passes' "$(verify success)" "0 The Pi runs this release: $link"
expect_equal 'it asks for the status of the given commit' \
  "$(cat "$REQUESTS")" "https://api.github.test/repos/owner/repo/commits/$commit/status"
expect_equal 'it waits while there is no status' \
  "$(verify pending pending success)" "0 The Pi runs this release: $link"
expect_equal 'failure fails and links to the commit' \
  "$(verify pending failure success)" "1 ::error::The release failed on the Pi: $link"
expect_equal 'no answer fails and says so' \
  "$(verify pending)" "1 ::error::The Pi did not answer within 20 minutes: $link"
expect_equal 'no answer takes 20 minutes' "$(($(paste -sd + "$SLEEPS")))" 1200
expect_equal 'an unreachable GitHub is not reported as a silent Pi' "$(verify unreachable)" '22 '
