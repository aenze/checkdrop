#!/usr/bin/env bash
# Starts both Caddy configurations in Docker with a few static files and checks the response
# headers the browser gets: security headers everywhere, no-cache on pages, a year on bundles.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${CADDY_IMAGE:-caddy:2.11.9-alpine}"
WORK="$(mktemp -d)"; containers=()
cleanup() { for name in "${containers[@]}"; do docker rm -f "$name" >/dev/null 2>&1 || true; done; rm -rf "$WORK"; }
trap cleanup EXIT
failures=0

mkdir -p "$WORK/srv/dashboard" "$WORK/srv/_astro" "$WORK/srv/cs"
printf '<!doctype html><title>Checkdrop</title>' | tee "$WORK/srv/index.html" "$WORK/srv/dashboard/index.html" "$WORK/srv/cs/index.html" "$WORK/srv/404.html" > /dev/null
printf 'console.log(1)' > "$WORK/srv/_astro/app.abc123.js"
chmod -R a+rX "$WORK/srv"
# Docker on Windows needs a native path for the bind mount.
SRV="$(cd "$WORK/srv" && { pwd -W 2>/dev/null || pwd; })"
web_caddyfile="$(cd "$ROOT/infra/web" && { pwd -W 2>/dev/null || pwd; })/Caddyfile"
site_caddyfile="$(cd "$ROOT/infra/site" && { pwd -W 2>/dev/null || pwd; })/Caddyfile"

start() { # start <name> <port> <caddyfile> [env…]
  local name="checkdrop-headers-$1-$$" port="$2" file="$3"; shift 3
  containers+=("$name")
  local env=(); for value in "$@"; do env+=(-e "$value"); done
  MSYS_NO_PATHCONV=1 docker run -d --name "$name" -p "127.0.0.1:$port:8080" "${env[@]}" \
    -v "$file:/etc/caddy/Caddyfile:ro" -v "$SRV:/srv:ro" "$IMAGE" \
    caddy run --config /etc/caddy/Caddyfile >/dev/null
}

headers() { curl -s -D - -o /dev/null "http://127.0.0.1:$1$2" | tr -d '\r'; }

# The headers are read whole first: grep -q stopping early must not break the pipe under pipefail.
expect() { # expect <description> <port> <path> <header line regex>
  local response; response="$(headers "$2" "$3")"
  if grep -Eiq "$4" <<< "$response"; then echo "ok   $1"; else
    echo "FAIL $1 ($3: missing $4)"; failures=$((failures + 1)); fi
}
reject() { # reject <description> <port> <path> <header line regex>
  local response; response="$(headers "$2" "$3")"
  if grep -Eiq "$4" <<< "$response"; then
    echo "FAIL $1 ($3: unexpected $4)"; failures=$((failures + 1)); else echo "ok   $1"; fi
}

start web 18091 "$web_caddyfile" CHECKDROP_ADMIN_AUTH=external CHECKDROP_SITE_ADDRESS=:8080
start site 18092 "$site_caddyfile"
for port in 18091 18092; do
  for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 0.2; done
done

CSP="^content-security-policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'$"
for target in "administration 18091 /dashboard/" "website 18092 /" "website 18092 /cs/"; do
  read -r label port path <<< "$target"
  expect "$label $path: CSP" "$port" "$path" "$CSP"
  expect "$label $path: HSTS" "$port" "$path" '^strict-transport-security: max-age=31536000$'
  expect "$label $path: COOP" "$port" "$path" '^cross-origin-opener-policy: same-origin$'
  expect "$label $path: no framing" "$port" "$path" '^x-frame-options: DENY$'
done
expect "administration page is revalidated" 18091 /dashboard/ '^cache-control: no-cache$'
expect "administration bundle is cached for a year" 18091 /_astro/app.abc123.js 'max-age=31536000, immutable'
reject "administration bundle is not marked no-cache" 18091 /_astro/app.abc123.js 'no-cache'
expect "website bundle is cached for a year" 18092 /_astro/app.abc123.js 'max-age=31536000, immutable'

[ "$failures" = 0 ] || { echo "$failures check(s) failed"; exit 1; }
echo "All header checks passed."
