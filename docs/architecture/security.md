# Security boundaries

What an installation protects: the customer values typed into forms, the administrator accounts,
the secrets in `.env` and the database.

## Network

- Caddy (`web`) is the only service with host ports (80 and 443, or one local port behind another
  proxy). It terminates HTTPS and forwards to the server (`app`).
- PostgreSQL runs only on the internal compose network `database`; it has no host port.
- Containers run read-only, without Linux capabilities and with `no-new-privileges`.

## Availability

- Private API authentication admits at most 600 syntactically valid attempts per IPv4 address or
  IPv6 /64 per minute and 32 concurrent key-store reads per process (at most 8 per client network), without a waiting
  queue. Invalid, revoked or unknown keys never consume the verified clients' shared 600/minute or per-key
  120/minute authentication budgets. A per-key rejection does not charge the shared budget.
- By default the IP comes from the Node socket; `X-Forwarded-For`, `X-Real-IP` and
  `CF-Connecting-IP` alone confer no trust. Behind a proxy, set `CHECKDROP_TRUSTED_PROXY_IPS` to a
  comma-separated list of its literal IP addresses (no hostnames, wildcards or CIDRs). Only a
  trusted peer's `X-Forwarded-For` chain is read, right to left, stopping at the first untrusted
  address. Configure the proxy to overwrite or append the actual client IP, and prevent bypasses
  of that proxy. IPv6 spellings and IPv4-mapped addresses are normalized; rate-limit keys group
  IPv6 interface identifiers by /64. Without this setting,
  clients behind a proxy or NAT share its IP budget. Missing socket information shares `unknown`.
- Both compose topologies give `web` and `app` fixed addresses on a dedicated `proxy` network
  shared only by these two services. This prevents the earlier-starting `app` from dynamically
  taking the trusted web address. The server trusts only the web address by default. Caddy forwards
  the single `{client_ip}` it resolved, rather than a client-supplied leftmost forwarding entry. Its upstream trust is
  configured separately with `CHECKDROP_UPSTREAM_PROXY_IPS` (space-separated IPs/CIDRs); the
  standard installation lists only loopback (not the host bridge gateway), staging trusts the
  host bridge gateway used by nginx. Host proxies reaching container ports need their actual
  immediate peer explicitly configured; loopback inside a container is not host loopback.
  Other ingress proxies must be explicitly configured and protected against bypass.
  Administrator setup/sign-in uses the same client-address resolver as private API requests.
- The dedicated bridge defaults to `172.31.255.0/29`, gateway `172.31.255.1`, web `172.31.255.2`,
  app `172.31.255.3`. Staging uses `172.31.254.0/29`, gateway `172.31.254.1`, web `172.31.254.2`,
  app `172.31.254.3` so the default staging and installation networks do not overlap. Each additional
  compose project on a host needs a distinct subnet, web/app addresses, gateway and published ports;
  `--project-name` alone does not isolate IPAM ranges. Existing bridges may need recreation during an upgrade; do not change
  a live network in place. If a range overlaps a host/VPN network, override `CHECKDROP_PROXY_SUBNET`,
  `CHECKDROP_PROXY_GATEWAY`, `CHECKDROP_WEB_PROXY_IP` and `CHECKDROP_APP_PROXY_IP` together before
  applying compose.
  An explicit `CHECKDROP_TRUSTED_PROXY_IPS` override must include the web address.
- Embed authentication has its own admission pool on runtime integration cache misses, including
  unknown site keys and OPTIONS misses: 600 attempts/minute per IPv4 or IPv6 /64, 32 concurrent
  lookups per process, at most 8 per client network. Cached integrations and callers sharing a load
  do not consume admission. Slots are released even after store errors. Admission 429 responses
  expose CORS and Retry-After without integration data or credentials. This pool cannot spend
  private-key admission capacity. OPTIONS still does not spend site/session budgets.
- Private-client IPs, embed-client IPs, verified keys, embed sites and embed sessions use separate
  pools, each capped at 10,000 entries. Live counters are never evicted to admit new identities.
  At IP pool capacity, new clients pass untracked under the concurrency limits; a shared overflow
  budget would let one sprayer of fresh IPv6 /64s refuse every new client. At session capacity, new sessions use their site's
  ceiling only (3,000/minute per operation bucket); existing session limits stay enforced.
  At site capacity, untracked site/bucket pairs share an aggregate 3,000/minute overflow budget.
  Site/session budgets are checked before either is charged, so denied sessions do not allocate
  counters or spend the site's budget. Verified-key storage still refuses new allocations at
  capacity, with a retry delay until the earliest expiry. Expired counters are swept at most once
  per second.
- On the hosted service, host nginx forwards to the installation on `127.0.0.1:14371`. The checked-in nginx
  snippets restrict origins to Cloudflare ranges and replace X-Forwarded-For with
  `$http_cf_connecting_ip`; do not change this to `$proxy_add_x_forwarded_for`. Direct IPv6 ingress
  through Docker's IPv4 userland proxy may expose only the bridge gateway; preserving IPv6 client
  identity depends on the host's Docker/ip6tables or a protected upstream proxy and must be checked
  on the target host before enabling shared per-IP budgets.
- These limits are local to a process. They bound authentication work and counter memory, but do
  not replace ingress limits or protect against traffic exhausting the host's network capacity.

## Administration

- Administrator password hashing and verification share at most eight concurrent scrypt jobs
  per process, including setup and the server-side password-reset CLI, with no waiting queue.
  Sign-in and setup return 429 when capacity is exhausted. Unknown accounts share one lazily generated dummy hash
  and still undergo the same password derivation. A distributed attack can occupy all eight
  slots and cause legitimate sign-ins to receive 429 until capacity is released.
- Each administrator rate-limit counter pool holds at most 10,000 keys and never evicts active
  limits. The client and account-per-client pools let new keys through untracked at capacity, so
  sprayed IPs or made-up e-mails cannot lock the administrator out. The per-account total (50 failures
  a minute across all clients) counts every typed e-mail the same way, so its 429 does not reveal
  whether an account exists. It is checked and charged in one step after the account lookup; when its
  pool is full, new unknown e-mails pass untracked while existing accounts are still tracked, so the
  total always applies to them, together with the scrypt limit. Only an attacker who keeps 10,000
  e-mails live in that pool can tell accounts apart, at 51 attempts per guess.
  An attempt refused for scrypt capacity or by the total is not counted against the account per
  client, and a refund never reaches into a window that started later. Counters use the time after
  the request body is read. Expired counters are swept at most once per second.
- Default sign-in is an administrator account with e-mail and password. Caddy checks the session
  with `forward_auth` before it serves the administration or the administration API.
- A request that changes something is accepted only with the `Origin` of the administration
  itself. The session cookie also travels with requests from other sites under the same domain,
  for example a shop next to its Checkdrop; such a page cannot start a scan or change a setting.
- The first account is created with a one-time setup code printed by the installer.
- `CHECKDROP_ADMIN_AUTH=external` turns the password sign-in off for installations behind an access
  proxy that authenticates every request. Use it only when nothing reaches Caddy around that proxy.

## Secrets

- The installer generates the database password, operator token, internal API key, embed signing
  secret, observation encryption key and setup code into `.env` with mode 600. Caddy adds the
  operator token and internal key to administration requests on the server side. They are never printed, except the setup
  code, which a person needs.
- Backups (`backups/`, mode 700) contain the database dump and a copy of `.env`; protect them like
  `.env`.
- API keys are shown once and stored only as one-way verifiers.

## Releases

- The release workflow runs installation, tests and the build of the checks with a read-only
  token. Only its publishing job may write images and release files; it runs no package manager
  and no code from npm packages outside the image builds, and uses only actions pinned to a
  commit. `tests/installer/workflows.sh` fails the checks when a workflow stops meeting this.
- Automatic updates trust the releases of the project's GitHub repository: the updater checks the
  downloaded files against the checksums of the release, and the images are pinned by digest.
  The release itself carries no separate signature. An installation that must not follow that
  trust sets `CHECKDROP_AUTO_UPDATE=false` and updates by hand after reading the release.

## Form data

- The page embeds one script tag with a public site key. The script loads a configuration bound to
  the site's allowed origins; no secret is ever sent to the browser.
- New fields only observe. Suggestions change a value only after the person confirms them, except
  formatting a valid Czech phone number, which can be undone with one click. Stopping a submit
  whose details make delivery impossible is a per-field setting that the administrator turns on.
- If Checkdrop does not answer in time, or any request fails, the form submits as before.
- The script never reads a password field, nor a field the shop marks with `autocomplete` as
  payment card data (`cc-*`), a one-time code or a password. No field mapping can change that,
  so a mistaken or tampered configuration cannot send such values to Checkdrop.
- Full values shown in the monitor are encrypted per value (AES-256-GCM, bound to the observation and
  field) with a key kept outside PostgreSQL. Observations and checkout events are deleted after
  90 days by the `jobs` service.
- Logs use field allow-lists and never contain request bodies, typed values, keys or sessions.
- Request bodies are size-limited before parsing, requests are rate-limited, and every external
  source (ARES, DNS, ČÚZK) has a timeout and reports `unknown` instead of failing the form.

Report vulnerabilities as described in [SECURITY.md](../../SECURITY.md).
