#!/usr/bin/env bash
# Runs ./checkdrop on a small filesystem that fills up, against a fake docker: .env holds the keys
# of the installation, so a write that does not fit must leave it exactly as it was.
#
# Needs a filesystem of a few hundred kB for the installation. On Linux the test mounts a tmpfs
# with sudo; elsewhere pass an empty one in CHECKDROP_TEST_SMALL_FS, for example
#   docker run --rm --tmpfs /small:size=256k,exec -e CHECKDROP_TEST_SMALL_FS=/small …
# Without either the test is skipped, except in CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
INSTALL="${CHECKDROP_TEST_SMALL_FS:-}"; MOUNTED=""
cleanup() {
  [ -n "$MOUNTED" ] && sudo -n umount "$MOUNTED" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT
if [ -z "$INSTALL" ]; then
  mkdir "$WORK/install"
  if [ "$(uname -s)" = Linux ] \
    && sudo -n mount -t tmpfs -o "size=256k,uid=$(id -u),gid=$(id -g),mode=700" tmpfs "$WORK/install" 2>/dev/null; then
    INSTALL="$WORK/install"; MOUNTED="$INSTALL"
  elif [ -n "${CI:-}" ]; then echo "FAIL no small filesystem for the test"; exit 1
  else echo "SKIP tests/installer/env.sh: no small filesystem (see the top of the file)"; exit 0
  fi
fi
WORK_URL="$(cd "$WORK" && { pwd -W 2>/dev/null || pwd; })"
failures=0

mkdir -p "$WORK/bin" "$WORK/state"
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker: every version is healthy. With FAKE_FILL set, the disk fills up right after the
# backup, when the update asks the database for its migrations.
printf '%s\n' "$*" >> "$FAKE_LOG"
args=" $* "
case "$args" in
  *" pg_dump "*) printf 'PGDMP-fake-dump' ;;
  *" pg_restore --list"*) head -c 5 | grep -q PGDMP ;;
  *"checkdrop_schema_migrations"*)
    [ -n "${FAKE_FILL:-}" ] && { cat /dev/zero > "$FAKE_FILL" 2>/dev/null || true; }
    echo 36 ;;
  *" up "*)
    env_file=""; prev=""
    for arg in "$@"; do [ "$prev" = --env-file ] && env_file="$arg"; prev="$arg"; done
    sed -n 's/^CHECKDROP_VERSION=//p' "$env_file" | tail -n 1 > "$FAKE_STATE/running" ;;
  *" ps -q "*) echo fake-container ;;
  *" inspect "*) echo healthy ;;
  *" exec -T app "*) printf '%s' "$(cat "$FAKE_STATE/running")" ;;
  *" run "*" node "*) code="${@: -1}"; exec node -e "$code" ;;
  *) exit 0 ;;
esac
FAKE
printf '#!/usr/bin/env bash\necho 1; echo 2; echo 3\n' > "$WORK/bin/seq"
printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/bin/sleep"
chmod +x "$WORK/bin/docker" "$WORK/bin/seq" "$WORK/bin/sleep"

mkdir -p "$WORK/releases/latest/download" "$WORK/releases/download/v0.2.0"
printf 'services: {}\n# 0.2.0\n' > "$WORK/releases/download/v0.2.0/compose.yaml"
cp "$ROOT/checkdrop" "$WORK/releases/download/v0.2.0/checkdrop"
sum() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
printf '{"version":"0.2.0","files":{"checkdrop":"%s","compose.yaml":"%s"}}\n' \
  "$(sum "$WORK/releases/download/v0.2.0/checkdrop")" "$(sum "$WORK/releases/download/v0.2.0/compose.yaml")" \
  > "$WORK/releases/latest/download/release.json"

# Made-up values in the shape of a real .env, comment included.
ENV_BEFORE='# Checkdrop installation settings.
CHECKDROP_POSTGRES_PASSWORD=made-up-password
CHECKDROP_OBSERVATION_ENCRYPTION_KEY=made-up-key
CHECKDROP_PUBLIC_URL=https://checks.example.com
CHECKDROP_VERSION=0.1.0
CHECKDROP_IMAGE_PREFIX=example/checkdrop'

install_copy() { # install_copy [no-env]
  find "$INSTALL" -mindepth 1 -delete
  mkdir -p "$INSTALL/backups"
  cp "$ROOT/checkdrop" "$INSTALL/checkdrop"
  printf 'services: {}\n# 0.1.0\n' > "$INSTALL/compose.yaml"
  if [ "${1:-}" != no-env ]; then printf '%s\n' "$ENV_BEFORE" > "$INSTALL/.env"; chmod 600 "$INSTALL/.env"; fi
  echo 0.1.0 > "$WORK/state/running"
  : > "$WORK/docker.log"
}
fill() { cat /dev/zero > "$INSTALL/filler" 2>/dev/null || true; }

run() { # run <FAKE_FILL or ""> <checkdrop arguments…>; prints the exit code
  local fill_file="$1"; shift
  set +e
  PATH="$WORK/bin:$PATH" FAKE_LOG="$WORK/docker.log" FAKE_STATE="$WORK/state" FAKE_FILL="$fill_file" \
    CHECKDROP_RELEASES_URL="file://$WORK_URL/releases" CHECKDROP_SKIP_PULL=1 CHECKDROP_INSTALL_VERSION=0.1.0 \
    "$INSTALL/checkdrop" "$@" > "$WORK/out" 2> "$WORK/err"
  echo $?
  set -e
}

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}
env_unchanged() { [ "$(cat "$INSTALL/.env")" = "$ENV_BEFORE" ]; }
env_mode() { stat -c %a "$INSTALL/.env"; }
no_leftovers() { [ -z "$(find "$INSTALL" -maxdepth 1 -name '.env.*')" ]; }

# 1. The disk fills up during an update. Putting the previous version back writes .env once more,
#    with the script's stop-on-error switched off: this is where the file used to end up empty.
install_copy
code="$(run "$INSTALL/filler" update --json)"
check "update on a full disk: fails" [ "$code" != 0 ]
check "update on a full disk: .env unchanged" env_unchanged
check "update on a full disk: .env still mode 600" [ "$(env_mode)" = 600 ]
check "update on a full disk: no half-written copy left" no_leftovers
check "update on a full disk: says why" grep -q 'Could not write' "$WORK/err"
check "update on a full disk: previous version running" [ "$(cat "$WORK/state/running")" = 0.1.0 ]

# 2. Changing a setting on a full disk.
install_copy; fill
code="$(run "" install --local --json)"
check "install again on a full disk: fails" [ "$code" != 0 ]
check "install again on a full disk: .env unchanged" env_unchanged
check "install again on a full disk: .env still mode 600" [ "$(env_mode)" = 600 ]
check "install again on a full disk: no half-written copy left" no_leftovers

# 3. A first installation on a full disk leaves no .env with half of the keys behind; the next
#    attempt would keep it and run without them.
install_copy no-env; fill
code="$(run "" install --local --json)"
check "first install on a full disk: fails" [ "$code" != 0 ]
check "first install on a full disk: no .env" [ ! -e "$INSTALL/.env" ]
check "first install on a full disk: no half-written copy left" no_leftovers

# 4. With room on the disk both still work.
install_copy no-env
code="$(run "" install --local --json)"
check "first install: succeeds" [ "$code" = 0 ]
check "first install: .env mode 600" [ "$(env_mode)" = 600 ]
check "first install: keeps the comment" grep -q '^# Checkdrop installation settings' "$INSTALL/.env"
check "first install: every key once, with a value" [ "$(grep -cE '^CHECKDROP_[A-Z_]+=.+' "$INSTALL/.env")" = 15 ]
check "first install: generated keys" grep -qE '^CHECKDROP_OBSERVATION_ENCRYPTION_KEY=[A-Za-z0-9_-]{40,}$' "$INSTALL/.env"
install_copy
code="$(run "" update --json)"
check "update: succeeds" grep -q '"status":"updated"' "$WORK/out"
check "update: only the version changed" [ "$(cat "$INSTALL/.env")" = "$(printf '%s\n' "$ENV_BEFORE" | grep -v '^CHECKDROP_VERSION=')
CHECKDROP_VERSION=0.2.0" ]
check "update: .env mode 600" [ "$(env_mode)" = 600 ]

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All installer .env checks passed."
