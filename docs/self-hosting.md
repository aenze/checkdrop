# Running a Checkdrop installation

Installation steps are in [INSTALL.md](../INSTALL.md). This page is for running it afterwards.

## What runs

| Service    | Role                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------- |
| `postgres` | The installation's only database, on a private Docker network                                |
| `migrate`  | Applies database migrations before every start of the server, then exits                     |
| `app`      | API, checkout script, administration API, sign-in                                            |
| `jobs`     | Address import after installation, then daily: RÚIAN check, 90-day cleanup, expired sessions |
| `web`      | Caddy: HTTPS, the administration, and the public API under `/v1/`                            |

Everything lives in the installation directory (default `/opt/checkdrop`): `checkdrop`,
`compose.yaml`, `.env` (settings and keys, mode 600), `state/` (update status) and `backups/`.
Data is in the Docker volumes `checkdrop_postgres` and `checkdrop_caddy-data`.

## Settings in `.env`

The installer writes them. After editing `.env` by hand, run `./checkdrop apply`.

| Setting                                                  | Meaning                                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CHECKDROP_PUBLIC_URL`                                   | Public address, e.g. `https://checks.example.com`; used in the script tag shops embed                                                                                          |
| `CHECKDROP_PUBLIC_API_URL`, `CHECKDROP_PUBLIC_ADMIN_URL` | Optional. Only when the API that shops embed and the administration use different public addresses; both default to `CHECKDROP_PUBLIC_URL`                                     |
| `CHECKDROP_SITE_ADDRESS`                                 | What Caddy serves: the domain (automatic HTTPS), `http://localhost`, or `:8080` behind another proxy                                                                           |
| `CHECKDROP_HTTP_BIND`, `CHECKDROP_HTTPS_BIND`            | Host ports, `80` and `443` by default                                                                                                                                          |
| `CHECKDROP_UPSTREAM_PROXY_IPS`                           | Only behind another proxy: its address as the web container sees it, e.g. `172.31.255.1/32` (see below)                                                                        |
| `CHECKDROP_AUTO_UPDATE`                                  | `true` (default) or `false`                                                                                                                                                    |
| `CHECKDROP_VERSION`                                      | Installed release; changed by `./checkdrop update`                                                                                                                             |
| `CHECKDROP_JOBS_TIME`                                    | Daily jobs time in UTC, `03:35` by default                                                                                                                                     |
| `CHECKDROP_ADMIN_AUTH`                                   | `password` (default). `external` only if an access proxy authenticates every request                                                                                           |
| Secrets                                                  | `CHECKDROP_POSTGRES_PASSWORD`, `…_OPERATOR_TOKEN`, `…_EMBED_SIGNING_SECRET`, `…_OBSERVATION_ENCRYPTION_KEY`, `…_PILOT_API_KEY`, `…_ADMIN_SETUP_CODE` — generated, never shared |

Losing `CHECKDROP_OBSERVATION_ENCRYPTION_KEY` makes stored monitor values unreadable. Every backup
keeps a copy of `.env` next to the database dump.

## Updates

`checkdrop update --auto` runs daily from a systemd timer (or cron). It reads `release.json` of the
newest release, and when a newer version exists it:

1. backs up the database and `.env` into `backups/` (the newest ten are kept);
2. downloads the new `compose.yaml` and `checkdrop` and checks them against the release checksums;
3. pulls the new images and starts them; migrations run first;
4. waits until the server reports the new version as healthy;
5. otherwise returns to the previous version and records why.

The administration shows the running version, a newer one if available, and the last result.
Manual: `./checkdrop update --check`, `./checkdrop update`. Turn automatic updates off with
`CHECKDROP_AUTO_UPDATE=false` in `.env`.

A released `compose.yaml` names the server and web images by digest (`…-server:<version>@sha256:…`),
so the images an installation runs cannot change after the release, even if a tag is pushed again.

### When the new version does not start

The migrations of the new version may already have run. `checkdrop` then:

1. starts the previous version on the new schema. Migrations only add tables, columns and allowed
   values, and a test in CI fails for a migration that drops, renames or rewrites something, so the
   previous version normally keeps working and nothing written since the backup is lost. The update
   is recorded as `rolled_back`;
2. only if the previous version does not become healthy on the new schema either, restores the
   database from the backup made at the start of the update and starts the previous version again.
   Whatever the server wrote between that backup and the restore (usually a few minutes of checks)
   is lost. This is also recorded as `rolled_back`, with a message that says the database was
   restored;
3. if that fails too, records `failed`. Restore the newest file in `backups/` by hand.

A version that failed is not retried automatically; `./checkdrop update` tries it again.

## Backups and moving

```bash
./checkdrop backup                          # backups/checkdrop-<version>-<time>.dump and env-<time>
./checkdrop restore backups/checkdrop-….dump
```

`restore` takes the path of a `.dump` file. It loads the dump into a scratch database first and swaps
it in only when the whole file loaded, so a bad file leaves the current data untouched. Address data
is left out of backups; the jobs service downloads it again after a restore.

### Moving to a new server

1. On the old server, run `./checkdrop backup` and copy both new files (`checkdrop-….dump` and the
   `env-…` file with the same time) to the new server.
2. On the new server, create the installation directory and put the backup in place:

   ```bash
   sudo mkdir -p /opt/checkdrop/backups
   sudo cp env-<time> /opt/checkdrop/.env && sudo chmod 600 /opt/checkdrop/.env
   sudo cp checkdrop-<version>-<time>.dump /opt/checkdrop/backups/
   ```

3. Point the domain to the new server and run `install.sh` with the same `--domain`. The installer
   keeps an existing `.env`: the secrets (including the observation encryption key) and
   `CHECKDROP_VERSION` stay as they were, only the address and port settings are written again. It
   starts that version with an empty database and prints a setup code, which you do not need.
4. In `/opt/checkdrop`, run `./checkdrop restore backups/checkdrop-<version>-<time>.dump`. The
   administrator accounts, sites and monitor come back; with automatic updates on, the next daily
   update brings the installation to the newest release.

## Behind another proxy

Set `CHECKDROP_SITE_ADDRESS=:8080`, `CHECKDROP_HTTP_BIND=127.0.0.1:8080` and
`CHECKDROP_PUBLIC_URL=https://<public name>`, then let your proxy terminate TLS and forward to
`127.0.0.1:8080` with the original `Host` header.

Your proxy reaches the web container through the gateway of its `proxy` network, `172.31.255.1` by
default, not through `127.0.0.1`. Set `CHECKDROP_UPSTREAM_PROXY_IPS=172.31.255.1/32` and have the
proxy replace `X-Forwarded-For` with the visitor's address (behind Cloudflare with nginx:
`proxy_set_header X-Forwarded-For $http_cf_connecting_ip;`). Without it every visitor shares the
proxy's address in rate limits. Make sure nothing but your proxy can reach the published port.

The `proxy` network uses `172.31.255.0/29`. If that range is taken on the host (`docker network
inspect`, `ip route`), set `CHECKDROP_PROXY_SUBNET`, `CHECKDROP_PROXY_GATEWAY`,
`CHECKDROP_WEB_PROXY_IP` and `CHECKDROP_APP_PROXY_IP` together, and the gateway in
`CHECKDROP_UPSTREAM_PROXY_IPS`.

## Resources

Measured on a local test installation (November 2026):

|                         |                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------- |
| First address import    | 3,023,704 addresses in about 5 minutes on 8 cores; expect 10–15 minutes on 2 cores |
| Database with addresses | 2.6 GB, Docker volume 3.8 GB                                                       |
| Memory at rest          | server ~50 MB, web ~30 MB, PostgreSQL ~100–600 MB; jobs ~400 MB during the import  |

## Problems

```bash
./checkdrop status            # what is wrong, in one screen
./checkdrop logs app          # or jobs, web, postgres
```

- **Certificate not issued:** the domain must point to this server and port 80 must be reachable.
- **Addresses stay “failed”:** the server cannot reach `vdp.cuzk.gov.cz`; the jobs service retries
  nightly, or restart it with `docker compose restart jobs` in the installation directory.
- **Forgotten password:** `./checkdrop reset-password admin@example.com` (new password on stdin).

## Stopping and removing

`docker compose stop` in the installation directory stops everything and keeps the data.
Removing data (`docker compose down -v`) cannot be undone; take a backup first.
