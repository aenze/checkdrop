#!/usr/bin/env bash
# Runs ./checkdrop update against a fake docker when the new version does not become healthy.
# The previous version must first be started on the new schema, keeping everything written since
# the backup; the database is restored from the pre-update backup only when that fails too.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
# curl needs a native path in a file:// address (Git Bash on Windows has /tmp elsewhere).
WORK_URL="$(cd "$WORK" && { pwd -W 2>/dev/null || pwd; })"
failures=0

mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker with a tiny model of one installation, kept in $FAKE_STATE:
#   running     version the last `compose up` started (read from the --env-file)
#   migrations  rows in checkdrop_schema_migrations: 36 before the update, 37 once 0.2.0 migrated
# Health: 0.2.0 never becomes healthy. 0.1.0 is healthy unless FAKE_OLD = needs-old-schema (and
# the schema has 37 migrations) or broken. FAKE_NEW_MIGRATES=0 makes 0.2.0 fail before migrating.
printf '%s\n' "$*" >> "$FAKE_LOG"
args=" $* "
running="$(cat "$FAKE_STATE/running")"; migrations="$(cat "$FAKE_STATE/migrations")"
healthy() {
  case "$running" in
    0.1.0)
      case "${FAKE_OLD:-ok}" in
        ok) return 0 ;;
        needs-old-schema) [ "$migrations" = 36 ] ;;
        *) return 1 ;;
      esac ;;
    *) return 1 ;;
  esac
}
case "$args" in
  *" pg_dump "*) printf 'PGDMP-fake-dump' ;;
  *" pg_restore --list"*) head -c 5 | grep -q PGDMP ;;
  *" pg_restore "*) cat > /dev/null ;;
  *"ALTER DATABASE checkdrop_restore RENAME TO checkdrop"*) echo 36 > "$FAKE_STATE/migrations" ;;
  *"checkdrop_schema_migrations"*) echo "$migrations" ;;
  *" up "*)
    env_file=""; prev=""
    for arg in "$@"; do [ "$prev" = --env-file ] && env_file="$arg"; prev="$arg"; done
    version="$(sed -n 's/^CHECKDROP_VERSION=//p' "$env_file" | tail -n 1)"
    echo "$version" > "$FAKE_STATE/running"
    [ "$version" = 0.2.0 ] && [ "${FAKE_NEW_MIGRATES:-1}" = 1 ] && echo 37 > "$FAKE_STATE/migrations"
    exit 0 ;;
  *" ps -q "*) echo fake-container ;;
  *" inspect "*) healthy && echo healthy || echo unhealthy ;;
  *" exec -T app "*) healthy && printf '%s' "$running" || exit 1 ;;
  *" run "*" node "*)
    # node_eval: run the script with the local Node instead of the server image.
    code="${@: -1}"; exec node -e "$code" ;;
  *) exit 0 ;;
esac
FAKE
# wait_healthy counts seconds with seq and sleep; three tries are enough against the fake.
printf '#!/usr/bin/env bash\necho 1; echo 2; echo 3\n' > "$WORK/bin/seq"
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/sleep"
chmod +x "$WORK/bin/docker" "$WORK/bin/seq" "$WORK/bin/sleep"

# Release 0.2.0 as the update downloads it, with matching checksums.
mkdir -p "$WORK/releases/latest/download" "$WORK/releases/download/v0.2.0"
printf 'services: {}\n# 0.2.0\n' > "$WORK/releases/download/v0.2.0/compose.yaml"
cp "$ROOT/checkdrop" "$WORK/releases/download/v0.2.0/checkdrop"
sum() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
printf '{"version":"0.2.0","files":{"checkdrop":"%s","compose.yaml":"%s"}}\n' \
  "$(sum "$WORK/releases/download/v0.2.0/checkdrop")" "$(sum "$WORK/releases/download/v0.2.0/compose.yaml")" \
  > "$WORK/releases/latest/download/release.json"

install_copy() {
  rm -rf "$WORK/install" "$WORK/state"; mkdir -p "$WORK/install/backups" "$WORK/state"
  cp "$ROOT/checkdrop" "$WORK/install/checkdrop"
  printf 'CHECKDROP_VERSION=0.1.0\nCHECKDROP_IMAGE_PREFIX=example/checkdrop\n' > "$WORK/install/.env"
  printf 'services: {}\n# 0.1.0\n' > "$WORK/install/compose.yaml"
  echo 0.1.0 > "$WORK/state/running"; echo 36 > "$WORK/state/migrations"
  : > "$WORK/docker.log"
}

run() { # run <FAKE_OLD> <FAKE_NEW_MIGRATES>; prints the exit code
  set +e
  PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" FAKE_STATE="$WORK/state" FAKE_OLD="$1" FAKE_NEW_MIGRATES="$2" \
    CHECKDROP_RELEASES_URL="file://$WORK_URL/releases" CHECKDROP_SKIP_PULL=1 \
    "$WORK/install/checkdrop" update --json > "$WORK/out" 2> "$WORK/err"
  echo $?
  set -e
}

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}

restored() { grep -q 'checkdrop_restore' "$WORK/docker.log"; }
last_update() { sed -n 's/.*"last_update":\({[^}]*}\).*/\1/p' "$WORK/install/state/update.json"; }
state_has() { grep -qF "$1" <<< "$(last_update)"; }
# Line numbers in the docker log: the first start of 0.1.0 after 0.2.0 failed, and the restore.
started_previous_before_restore() {
  local up restore
  up="$(grep -n ' up ' "$WORK/docker.log" | sed -n '2p' | cut -d: -f1)"
  restore="$(grep -n 'checkdrop_restore' "$WORK/docker.log" | head -n 1 | cut -d: -f1)"
  [ -n "$up" ] && [ -n "$restore" ] && [ "$up" -lt "$restore" ]
}

# 1. New version unhealthy, migrations ran, previous version runs on the new schema: no restore.
install_copy
code="$(run ok 1)"
check "new schema: exits 1" [ "$code" = 1 ]
check "new schema: reports rolled_back" grep -q '"error":"rolled_back"' "$WORK/out"
check "new schema: previous version configured" grep -q '^CHECKDROP_VERSION=0.1.0$' "$WORK/install/.env"
check "new schema: previous compose.yaml back" grep -q '# 0.1.0' "$WORK/install/compose.yaml"
check "new schema: previous version running" [ "$(cat "$WORK/state/running")" = 0.1.0 ]
check "new schema: database not restored" bash -c "! grep -q checkdrop_restore '$WORK/docker.log'"
check "new schema: migrations of 0.2.0 kept" [ "$(cat "$WORK/state/migrations")" = 37 ]
check "new schema: state rolled_back" state_has '"state":"rolled_back"'
check "new schema: state says no data was restored" state_has 'database schema of 0.2.0. No data was restored'
check "new schema: backup was made first" [ -n "$(find "$WORK/install/backups" -name 'checkdrop-0.1.0-*.dump')" ]

# 2. Previous version does not run on the new schema either: start it first, then restore.
install_copy
code="$(run needs-old-schema 1)"
check "old schema needed: exits 1" [ "$code" = 1 ]
check "old schema needed: reports rolled_back" grep -q '"error":"rolled_back"' "$WORK/out"
check "old schema needed: database restored" restored
check "old schema needed: previous version tried before the restore" started_previous_before_restore
check "old schema needed: restored schema" [ "$(cat "$WORK/state/migrations")" = 36 ]
check "old schema needed: previous version running" [ "$(cat "$WORK/state/running")" = 0.1.0 ]
check "old schema needed: state rolled_back" state_has '"state":"rolled_back"'
check "old schema needed: state says data since the backup was lost" state_has 'restored from the backup made before the update. Changes since that backup were lost'

# 3. New version fails before migrating: plain rollback, nothing restored.
install_copy
code="$(run ok 0)"
check "no migrations: reports rolled_back" grep -q '"error":"rolled_back"' "$WORK/out"
check "no migrations: database not restored" bash -c "! grep -q checkdrop_restore '$WORK/docker.log'"
check "no migrations: state message" state_has 'returned to 0.1.0."'

# 4. Previous version broken whatever the schema: restore is tried, then the update reports failure.
install_copy
code="$(run broken 1)"
check "both broken: exits 1" [ "$code" = 1 ]
check "both broken: reports update_failed" grep -q '"error":"update_failed"' "$WORK/out"
check "both broken: database restore tried" restored
check "both broken: state failed" state_has '"state":"failed"'
check "both broken: previous version configured" grep -q '^CHECKDROP_VERSION=0.1.0$' "$WORK/install/.env"

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All installer rollback checks passed."
