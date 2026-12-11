#!/usr/bin/env bash
# Checks scripts/release/manifest.mjs on a copy of the release files: the published compose.yaml
# must pin both Checkdrop images by digest, release.json must carry the checksums of the files as
# published, and bad input must stop the release before anything is written.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
failures=0
SERVER="sha256:$(printf 'a%.0s' $(seq 1 64))"
WEB="sha256:$(printf 'b%.0s' $(seq 1 64))"
PREFIX="ghcr.io/example/checkdrop"

check() { # check <description> <condition…>
  local what="$1"; shift
  if "$@"; then echo "ok   $what"; else echo "FAIL $what"; failures=$((failures + 1)); fi
}
fresh() { rm -rf "$WORK/release"; mkdir -p "$WORK/release"; cp "$ROOT/checkdrop" "$ROOT/compose.yaml" "$WORK/release/"; }
manifest() { set +e; node "$ROOT/scripts/release/manifest.mjs" "$@" > "$WORK/out" 2> "$WORK/err"; echo $?; set -e; }
sum() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
field() { node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(process.argv[2].split(".").reduce((o,k)=>o?.[k],m)))' "$WORK/release/release.json" "$1"; }

fresh
code="$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER" "$WEB")"
check "manifest with digests exits 0" [ "$code" = 0 ]
check "server image is pinned" grep -q "^  image: \${CHECKDROP_IMAGE_PREFIX:-ghcr.io/aenze/checkdrop}-server:\${CHECKDROP_VERSION:?CHECKDROP_VERSION is required}@$SERVER\$" "$WORK/release/compose.yaml"
check "web image is pinned" grep -q "^    image: \${CHECKDROP_IMAGE_PREFIX:-ghcr.io/aenze/checkdrop}-web:\${CHECKDROP_VERSION}@$WEB\$" "$WORK/release/compose.yaml"
check "only the two image lines changed" [ "$(diff "$ROOT/compose.yaml" "$WORK/release/compose.yaml" | grep -c '^>')" = 2 ]
check "every Checkdrop image has a digest" bash -c "! grep 'image:.*CHECKDROP_IMAGE_PREFIX' '$WORK/release/compose.yaml' | grep -v '@sha256:'"
check "release.json has the version" [ "$(field version)" = 1.2.3 ]
check "release.json names the pinned server image" [ "$(field images.server)" = "$PREFIX-server:1.2.3@$SERVER" ]
check "release.json names the pinned web image" [ "$(field images.web)" = "$PREFIX-web:1.2.3@$WEB" ]
check "compose.yaml checksum is of the published, pinned file" [ "$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).files["compose.yaml"])' "$WORK/release/release.json")" = "$(sum "$WORK/release/compose.yaml")" ]
check "checkdrop checksum matches" [ "$(field files.checkdrop)" = "$(sum "$WORK/release/checkdrop")" ]
# install.sh reads release.json with sed; it must still find the version and both checksums.
manifest_line="$(cat "$WORK/release/release.json")"
check "install.sh finds the compose.yaml checksum" [ "$(printf '%s' "$manifest_line" | sed -n 's/.*"compose.yaml":"\([a-f0-9]\{64\}\)".*/\1/p')" = "$(sum "$WORK/release/compose.yaml")" ]
check "install.sh finds the checkdrop checksum" [ "$(printf '%s' "$manifest_line" | sed -n 's/.*"checkdrop":"\([a-f0-9]\{64\}\)".*/\1/p')" = "$(sum "$WORK/release/checkdrop")" ]
check "install.sh finds the version" [ "$(printf '%s' "$manifest_line" | sed -n 's/.*"version":"\([0-9][0-9.]*[0-9]\)".*/\1/p')" = 1.2.3 ]

# The update helper in checkdrop runs the pinned server image, not the tag.
mkdir -p "$WORK/install"
cp "$WORK/release/compose.yaml" "$WORK/install/compose.yaml"
printf 'CHECKDROP_VERSION=1.2.3\nCHECKDROP_IMAGE_PREFIX=%s\n' "$PREFIX" > "$WORK/install/.env"
image="$(DIR="$WORK/install" ENV_FILE="$WORK/install/.env" bash -c "$(sed -n '/^env_get()/p; /^server_image() {/,/^}/p' "$ROOT/checkdrop"); server_image")"
check "checkdrop runs the server image by digest" [ "$image" = "$PREFIX-server@$SERVER" ]
cp "$ROOT/compose.yaml" "$WORK/install/compose.yaml"
image="$(DIR="$WORK/install" ENV_FILE="$WORK/install/.env" bash -c "$(sed -n '/^env_get()/p; /^server_image() {/,/^}/p' "$ROOT/checkdrop"); server_image")"
check "checkdrop falls back to the tag without a digest" [ "$image" = "$PREFIX-server:1.2.3" ]

# Docker Compose must accept the pinned file and resolve the digests (skipped only without Docker).
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  printf 'CHECKDROP_VERSION=1.2.3\nCHECKDROP_IMAGE_PREFIX=%s\nCHECKDROP_POSTGRES_PASSWORD=x\nCHECKDROP_PUBLIC_URL=http://localhost:8080\nCHECKDROP_OPERATOR_TOKEN=x\nCHECKDROP_PILOT_API_KEY=x\nCHECKDROP_EMBED_SIGNING_SECRET=x\nCHECKDROP_OBSERVATION_ENCRYPTION_KEY=x\nCHECKDROP_SITE_ADDRESS=http://localhost\n' "$PREFIX" > "$WORK/ci.env"
  images="$(docker compose --env-file "$WORK/ci.env" -f "$WORK/release/compose.yaml" config --images | sort -u | tr '\n' ' ')"
  check "compose resolves the pinned images" [ "$images" = "$PREFIX-server:1.2.3@$SERVER $PREFIX-web:1.2.3@$WEB postgres:18-alpine " ]
else
  echo "skip compose resolves the pinned images (no Docker)"
fi

# Bad input stops before anything is written.
for bad in "missing" "sha256:short" "sha256:$(printf 'A%.0s' $(seq 1 64))" "${SERVER}x"; do
  fresh
  if [ "$bad" = missing ]; then code="$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER")"
  else code="$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$bad" "$WEB")"; fi
  check "digest '$bad' is refused" [ "$code" = 2 ]
  check "digest '$bad' leaves compose.yaml as it was" cmp -s "$ROOT/compose.yaml" "$WORK/release/compose.yaml"
  check "digest '$bad' writes no release.json" [ ! -e "$WORK/release/release.json" ]
done
fresh
check "an uppercase image prefix is refused" [ "$(manifest 1.2.3 ghcr.io/Example/checkdrop "$WORK/release" "$SERVER" "$WEB")" = 2 ]
check "a version that is not x.y.z is refused" [ "$(manifest 1.2 "$PREFIX" "$WORK/release" "$SERVER" "$WEB")" = 2 ]
# Running twice, or on a compose.yaml whose image lines changed shape, must not publish anything.
fresh
manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER" "$WEB" > /dev/null
rm "$WORK/release/release.json"
check "an already pinned compose.yaml is refused" [ "$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER" "$WEB")" = 2 ]
check "the refusal says which image" grep -q "server image exactly once" "$WORK/err"
fresh
sed -i 's/-web:\${CHECKDROP_VERSION}/-web:latest/' "$WORK/release/compose.yaml"
check "a web image without the version is refused" [ "$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER" "$WEB")" = 2 ]
check "nothing is written for it" [ ! -e "$WORK/release/release.json" ]
fresh
printf '  extra:\n    image: ${CHECKDROP_IMAGE_PREFIX:-ghcr.io/aenze/checkdrop}-extra:${CHECKDROP_VERSION}\n' >> "$WORK/release/compose.yaml"
check "a third Checkdrop image without a digest is refused" [ "$(manifest 1.2.3 "$PREFIX" "$WORK/release" "$SERVER" "$WEB")" = 2 ]

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All release manifest checks passed."
