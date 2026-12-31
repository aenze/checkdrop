#!/usr/bin/env bash
# Checks the GitHub workflows that build and publish Checkdrop. Every installation updates itself
# from what the release workflow publishes, so the token that can publish must never be within
# reach of code from npm packages or of an action whose tag someone else can move.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RELEASE="$ROOT/.github/workflows/release.yml"
failures=0

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}
# Lines of one job, without comments.
job() { awk -v job="$2" '$0 == "  " job ":" { inside = 1; next } inside && /^  [A-Za-z_-]+:$/ { inside = 0 } inside' "$1" | grep -vE '^\s*#' || true; }
jobs() { awk '/^jobs:$/ { inside = 1; next } inside && /^  [A-Za-z_-]+:$/ { sub(/^  /, ""); sub(/:$/, ""); print }' "$1"; }
# The workflow-wide permissions block, one "name: level" per line.
defaults() { awk '/^permissions:$/ { inside = 1; next } inside && /^[^ #]/ { inside = 0 } inside && /^  [a-z-]+: / { sub(/^  /, ""); print }' "$1"; }

for workflow in "$ROOT"/.github/workflows/*.yml; do
  name="$(basename "$workflow")"
  unpinned="$(grep -nE '^\s*(- )?uses:' "$workflow" \
    | grep -vE 'uses: [A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[a-f0-9]{40} # v[0-9]+\.[0-9]+\.[0-9]+$' || true)"
  check "$name: every action is pinned to a commit, with its version in a comment" [ -z "$unpinned" ]
  check "$name: no checkout leaves the token in the working copy" \
    [ "$(grep -c 'uses: actions/checkout@' "$workflow")" = "$(grep -c 'persist-credentials: false' "$workflow")" ]
  check "$name: the workflow-wide token is read-only" [ "$(defaults "$workflow")" = "contents: read" ]
  for job in $(jobs "$workflow"); do
    if job "$workflow" "$job" | grep -qE ':\s*write\s*$'; then
      check "$name: only the release publish job may write ($job)" [ "$name/$job" = "release.yml/publish" ]
    fi
  done
done

publish="$(job "$RELEASE" publish)"
verify="$(job "$RELEASE" verify)"
check "release: the publish job exists and may write" grep -qE '^\s+contents: write$' <<<"$publish"
check "release: publishing waits for the checks" grep -qE '^\s+needs: verify$' <<<"$publish"
check "release: the checks run in the read-only job" grep -qF 'pnpm run ci' <<<"$verify"
check "release: the read-only job installs from the lockfile" grep -qF 'pnpm install --frozen-lockfile' <<<"$verify"
check "release: no package manager runs next to the publishing token" \
  bash -c '! grep -qE "(^|[^A-Za-z0-9_./-])(pnpm|npm|npx|yarn|corepack|bun)([^A-Za-z0-9_-]|\$)" <<<"$1"' _ "$publish"
check "release: the publishing job uses only GitHub's and Docker's own actions" \
  bash -c '! grep -E "uses: " <<<"$1" | grep -qvE "uses: (actions|docker)/"' _ "$publish"

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
