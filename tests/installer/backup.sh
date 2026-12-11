#!/usr/bin/env bash
# Runs ./checkdrop backup and update against a fake docker, so no containers are needed:
# a failed, empty or unreadable database dump must stop with an error, write no backup,
# keep the previous backups and, during an update, change nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
# curl needs a native path in a file:// address (Git Bash on Windows has /tmp elsewhere).
WORK_URL="$(cd "$WORK" && { pwd -W 2>/dev/null || pwd; })"
failures=0

mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker: FAKE_DUMP = ok | fail | empty | garbage decides what pg_dump produces.
printf '%s\n' "$*" >> "$FAKE_LOG"
args=" $* "
case "$args" in
  *" pg_dump "*)
    case "${FAKE_DUMP:-ok}" in
      ok) printf 'PGDMP-fake-dump' ;;
      fail) printf 'partial'; exit 1 ;;
      empty) ;;
      garbage) printf 'not a dump' ;;
    esac ;;
  *" pg_restore --list"*) head -c 5 | grep -q PGDMP ;;
  *" run "*" node "*)
    # node_eval: run the script with the local Node instead of the server image.
    code="${@: -1}"; exec node -e "$code" ;;
  *" exec -T app "*) exit 1 ;;
  *) exit 0 ;;
esac
FAKE
chmod +x "$WORK/bin/docker"

install_copy() {
  rm -rf "$WORK/install"; mkdir -p "$WORK/install/backups"
  cp "$ROOT/checkdrop" "$WORK/install/checkdrop"
  printf 'CHECKDROP_VERSION=0.1.0\nCHECKDROP_IMAGE_PREFIX=example/checkdrop\n' > "$WORK/install/.env"
  printf 'services: {}\n' > "$WORK/install/compose.yaml"
  printf 'PGDMP-old' > "$WORK/install/backups/checkdrop-0.1.0-20260101T000000Z.dump"
  : > "$WORK/docker.log"
}

run() { # run <FAKE_DUMP> <checkdrop arguments…>; prints the exit code
  local dump="$1"; shift
  set +e
  PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" FAKE_DUMP="$dump" \
    CHECKDROP_RELEASES_URL="file://$WORK_URL/releases" CHECKDROP_SKIP_PULL=1 \
    "$WORK/install/checkdrop" "$@" > "$WORK/out" 2> "$WORK/err"
  echo $?
  set -e
}

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}

dumps() { find "$WORK/install/backups" -name 'checkdrop-*.dump*' | wc -l | tr -d ' '; }

for mode in fail empty garbage; do
  install_copy
  code="$(run "$mode" backup)"
  check "backup with $mode dump exits 1" [ "$code" = 1 ]
  check "backup with $mode dump says why" grep -q "backup failed" "$WORK/err"
  check "backup with $mode dump keeps only the old backup" [ "$(dumps)" = 1 ]
  check "backup with $mode dump writes no env copy" [ -z "$(find "$WORK/install/backups" -name 'env-*')" ]
done

install_copy
code="$(run ok backup)"
check "good backup exits 0" [ "$code" = 0 ]
check "good backup prints its file" grep -q '/backups/checkdrop-0.1.0-.*\.dump$' "$WORK/out"
check "good backup is kept next to the old one" [ "$(dumps)" = 2 ]

# An update to a newer release must not download or start anything when the backup fails.
mkdir -p "$WORK/releases/latest/download"
printf '{"version":"0.2.0","files":{}}' > "$WORK/releases/latest/download/release.json"
for mode in fail empty; do
  install_copy
  code="$(run "$mode" update)"
  check "update with $mode backup exits 1" [ "$code" = 1 ]
  check "update with $mode backup ran the dump" grep -q pg_dump "$WORK/docker.log"
  check "update with $mode backup says why" grep -q "backup before the update failed" "$WORK/err"
  check "update with $mode backup keeps the version" grep -q '^CHECKDROP_VERSION=0.1.0$' "$WORK/install/.env"
  check "update with $mode backup starts nothing" bash -c "! grep -Eq ' (up|pull|stop) ' '$WORK/docker.log'"
  check "update with $mode backup records no failed release" bash -c "! grep -q '\"state\":\"failed\"' '$WORK/install/state/update.json'"
done

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All installer backup checks passed."
