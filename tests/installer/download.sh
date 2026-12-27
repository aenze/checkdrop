#!/usr/bin/env bash
# Runs ./checkdrop update --auto against a fake docker when the files of the new version do not
# arrive or arrive damaged. Nothing may change, and the next night must try the version again:
# only a version that did not start here is skipped.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
# curl needs a native path in a file:// address (Git Bash on Windows has /tmp elsewhere).
WORK_URL="$(cd "$WORK" && { pwd -W 2>/dev/null || pwd; })"
failures=0

mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker: 0.1.0 is always healthy, 0.2.0 unless FAKE_NEW=broken.
printf '%s\n' "$*" >> "$FAKE_LOG"
args=" $* "
running="$(cat "$FAKE_STATE/running")"
healthy() { [ "$running" = 0.1.0 ] || [ "${FAKE_NEW:-ok}" = ok ]; }
case "$args" in
  *" pg_dump "*) printf 'PGDMP-fake-dump' ;;
  *" pg_restore --list"*) head -c 5 | grep -q PGDMP ;;
  *"checkdrop_schema_migrations"*) echo 36 ;;
  *" up "*)
    env_file=""; prev=""
    for arg in "$@"; do [ "$prev" = --env-file ] && env_file="$arg"; prev="$arg"; done
    sed -n 's/^CHECKDROP_VERSION=//p' "$env_file" | tail -n 1 > "$FAKE_STATE/running" ;;
  *" ps -q "*) echo fake-container ;;
  *" inspect "*) healthy && echo healthy || echo unhealthy ;;
  *" exec -T app "*) healthy && printf '%s' "$running" || exit 1 ;;
  *" run "*" node "*) code="${@: -1}"; exec node -e "$code" ;;
  *) exit 0 ;;
esac
FAKE
printf '#!/usr/bin/env bash\necho 1; echo 2; echo 3\n' > "$WORK/bin/seq"
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/sleep"
chmod +x "$WORK/bin/docker" "$WORK/bin/seq" "$WORK/bin/sleep"

sum() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
release() { # release <ok|missing|damaged>: the files of 0.2.0 as the update finds them
  rm -rf "$WORK/releases"; mkdir -p "$WORK/releases/latest/download" "$WORK/releases/download/v0.2.0"
  printf 'services: {}\n# 0.2.0\n' > "$WORK/releases/download/v0.2.0/compose.yaml"
  cp "$ROOT/checkdrop" "$WORK/releases/download/v0.2.0/checkdrop"
  printf '{"version":"0.2.0","files":{"checkdrop":"%s","compose.yaml":"%s"}}\n' \
    "$(sum "$WORK/releases/download/v0.2.0/checkdrop")" "$(sum "$WORK/releases/download/v0.2.0/compose.yaml")" \
    > "$WORK/releases/latest/download/release.json"
  case "$1" in
    missing) rm "$WORK/releases/download/v0.2.0/checkdrop" ;;
    damaged) printf 'services' > "$WORK/releases/download/v0.2.0/compose.yaml" ;;
  esac
}

install_copy() {
  rm -rf "$WORK/install" "$WORK/state"; mkdir -p "$WORK/install/backups" "$WORK/state"
  cp "$ROOT/checkdrop" "$WORK/install/checkdrop"
  printf 'CHECKDROP_VERSION=0.1.0\nCHECKDROP_IMAGE_PREFIX=example/checkdrop\n' > "$WORK/install/.env"
  printf 'services: {}\n# 0.1.0\n' > "$WORK/install/compose.yaml"
  echo 0.1.0 > "$WORK/state/running"
  : > "$WORK/docker.log"
}

run() { # run <FAKE_NEW>; one night of the automatic update, prints the exit code
  set +e
  PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" FAKE_STATE="$WORK/state" FAKE_NEW="$1" \
    CHECKDROP_RELEASES_URL="file://$WORK_URL/releases" CHECKDROP_SKIP_PULL=1 \
    "$WORK/install/checkdrop" update --auto --json > "$WORK/out" 2> "$WORK/err"
  echo $?
  set -e
}

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}
unchanged() {
  grep -q '^CHECKDROP_VERSION=0.1.0$' "$WORK/install/.env" && grep -q '# 0.1.0' "$WORK/install/compose.yaml" \
    && [ "$(cat "$WORK/state/running")" = 0.1.0 ] && ! grep -q ' up ' "$WORK/docker.log"
}
not_recorded() { ! grep -Eq '"state":"(rolled_back|failed)"' "$WORK/install/state/update.json"; }

for problem in missing damaged; do
  install_copy; release "$problem"
  code="$(run ok)"
  check "$problem download: exits 1" [ "$code" = 1 ]
  check "$problem download: says so in JSON" grep -Eq '"error":"(download_failed|checksum_mismatch)"' "$WORK/out"
  check "$problem download: nothing changed" unchanged
  check "$problem download: version not recorded as failed" not_recorded
  # The next night the same trouble is tried again, not skipped.
  code="$(run ok)"
  check "$problem download, second night: tried again" grep -Eq '"error":"(download_failed|checksum_mismatch)"' "$WORK/out"
  # And once the files arrive whole, the version is installed.
  release ok
  code="$(run ok)"
  check "$problem download, files back: updated" grep -q '"status":"updated","from":"0.1.0","to":"0.2.0"' "$WORK/out"
  check "$problem download, files back: new version running" [ "$(cat "$WORK/state/running")" = 0.2.0 ]
done

# A version that did not start here is still skipped by the automatic update.
install_copy; release ok
code="$(run broken)"
check "broken version: rolled back" grep -q '"error":"rolled_back"' "$WORK/out"
: > "$WORK/docker.log"
code="$(run broken)"
check "broken version, second night: skipped" grep -q 'Skipping 0.2.0' "$WORK/err"
check "broken version, second night: not started again" bash -c "! grep -q ' up ' '$WORK/docker.log'"

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All installer download checks passed."
