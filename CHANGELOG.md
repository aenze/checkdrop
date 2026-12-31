# Changelog

Every release lists what changed for people running Checkdrop and whether it contains database
migrations. Installations update automatically; migrations run before the new server starts.

## 0.1.18 — 2026-12-31

- **Card, one-time code and password fields are never read.** The checkout script already skipped
  password inputs. It now also skips every field the shop marks with `autocomplete` as payment card
  data (`cc-*`), a one-time code or a password, whatever the field mapping in the administration
  says. Name, e-mail, phone and address fields work as before.
- **Changes in the administration only from the administration.** A request that changes something is
  accepted only when it comes from the administration's own pages. Signing in already worked this way.
- **Safer releases.** Dependencies, tests and builds run without the right to publish, and every
  GitHub action used is pinned to an exact revision. Images and release files stay the same.

No database migrations.

## 0.1.17 — 2026-12-30

- **Company suggestions stay within one shop.** While a customer types the first digits of a Czech
  company number (IČO), Checkdrop suggests companies the server has already looked up. The checkout
  script now offers only companies looked up during the same visit, and a private key only companies
  looked up by the same shop. Before, an installation with several shops in one project could
  suggest a company another shop's customer had looked up. Search by name and the lookup of a
  complete number work as before.

No database migrations.

## 0.1.16 — 2026-12-27

- **Correcting a digit in the middle of a phone.** After every key the caret jumped to the end of
  the number, so a customer who deleted a wrong digit typed the right one at the end:
  `+420 777 123 456` with the 1 replaced by a 9 became `+420 777 234 569`, and the order could leave
  with that number. The caret now stays where the customer edits: typing, Backspace, Delete, a
  selection and a paste.
- **Deleting the first digit keeps `+420`.** In `+420 700 123 456`, deleting the 7 left `+123 456`,
  because the two zeros were read as a dialling code. A code is now read only from what the customer
  types or pastes.
- **Slovak numbers with a 0 only at home.** `0905 123 456` becomes `+421 905 123 456` only when the
  country of the order is Czechia or Slovakia, or the form has no country to choose. With another
  country the digits stay as typed: Croatian and Ukrainian mobiles are written the same way.
- **A full disk no longer empties `.env`.** When the disk filled up during an update, putting the
  previous version back could replace `.env` with an empty file. The passwords and the encryption
  key were gone and the services did not start until someone restored the file from `backups/`.
  `.env` is now replaced only by a complete new file, written and read back first. A first
  installation on a full disk leaves no half-written `.env` behind either.
- **A failed download is tried again the next night.** Files of a new version that arrived damaged
  were recorded like a version that does not start, and automatic updates skipped that version
  until someone ran `./checkdrop update`. A download that fails now ends with `download_failed` or
  `checksum_mismatch`, changes nothing and is tried again.
- **A failed nightly cleanup is tried again within the hour.** When the removal of observations
  older than 90 days or of expired sessions failed once, for example while the database was
  restarting, it waited for the next night. It now runs again every hour until it passes, also
  after a restart of the jobs service. The address update still waits for the night.
- **The Monitor shows how a checkout ended.** The state of a checkout was loaded only when the
  list of cases changed, so an order placed later stayed "in progress" until the page was loaded
  again. It now loads with every refresh, without the column blinking. A second checkout in the
  same browser tab is a visit of its own, so it no longer counts as finished because of the first
  order; the thank-you page still reports the order for the visit that made it.
- Migrations: none.

## 0.1.15 — 2026-12-23

- **Phone fields with a character limit.** In a field limited to 16–21 characters, where the `+420 `
  prefill does not fit, a Czech number starting with 420 was read as a dialling code: `420123456`
  became `+420 123 456` and the order stopped. The same happened to `420777123456` typed into a
  16-character field. The digits now stay as typed until it is clear what they are.
- **Slovak numbers written with a 0.** `0905 123 456` behind the prefilled `+420 ` now becomes
  `+421 905 123 456`. Before, the customer had to type `+421`.
- **An update never restores a backup by mistake.** When the database did not answer after a failed
  update, `./checkdrop` could take that for a changed schema and put the backup back, losing the
  checks recorded since. It now leaves the data alone and says so. An update does not start when the
  database does not answer at all.
- **Dependencies** updated to their current patch and minor versions.
- Migrations: none.

## 0.1.14 — 2026-12-23

- **Phone and PSČ in a number field.** A shop with `<input type="number">` for the phone could not
  take an order: the script formatted the number with a space, which the browser refuses, and emptied
  the field on every key. The digits now stay as typed, and picking an address fills a numeric PSČ.
- **A number with its own dialling code.** The phone field shows `+420 ` ready. A customer who pasted
  or typed the whole number behind it ended up with `+420 +420 777 123 456`, and a foreign number
  could not be entered at all. The customer's own code (`+`, `00`, or `420`/`421` without the plus)
  now replaces the ready one.
- **Short and digits-only phone fields.** In a field limited to fewer characters than
  `+420 777 123 456`, or whose `pattern` refuses it, the digits stay as typed.
- **Passwords are never read.** A page change could move a password field under the selector of a
  mapped field, for example a name, and the script sent its value for checking.
- **Pausing works on open pages.** A checkout that was already open kept the old rules and could still
  stop the order. The first refused request now removes them.
- **A database restart no longer ends the server.** Lost connections are logged as
  `database_connection_lost` and replaced; checks fail open in the meantime.
- **Monitor privacy.** Previews keep only the first letters of a company name, street and town. Before,
  the name of a sole trader and the street stayed readable. Address queries are stored only after the
  customer picks a suggestion, so the monitor shows fewer address rows.
- Migrations: none. Rows stored earlier keep their previews until they expire after 90 days.

## 0.1.13 — 2026-12-23

- **Address search with a typo in the city.** A city one typo away from exactly one Czech
  municipality ("teplsice" for Teplice) is searched as that municipality. Before, the search went
  through every address in the country, ran into its time limit and answered `unavailable`, as if
  the service were down.
- **Security updates.** Hono 4.13.27 in the server; `domutils` 4.1.2 in the website build only.
- Aenze s.r.o. now operates Checkdrop. The website and MIT copyright notices reflect the change.
- Migrations: none.

## 0.1.12 — 2026-12-11

- **Company suggestions stay within one project.** Suggestions while typing an IČO came from one
  shared memory of every ARES answer, so a site key of one shop could list companies that
  customers of other shops had looked up. Each project now has its own, and the search stops at
  the limit.
- **Limits for the shop script.** Each public network address gets at most 300 requests a minute
  per site, and each shop stores at most 200,000 requests a day (Prague days). Above the daily
  quota the checks still answer; only usage, monitor rows and events are not stored, and the log
  says so once a day. `CHECKDROP_EMBED_CLIENT_LIMIT` and `CHECKDROP_EMBED_DAILY_WRITES` in `.env`
  change them; `0` turns one off.
- **Bounded request bodies.** Validation, operator and administrator sign-in routes read at most
  64 KiB, also without `Content-Length`. A form scan refuses an address on another domain before
  fetching it. Encrypted monitor values need the full 16-byte authentication tag.
- **Shop script.** Works again after the browser's Back button restores the page, no longer sends a
  value the customer has just erased, skips fields of other forms (search, newsletter), works on
  plain HTTP pages, and clears its hints when the form is reset.
- **Checks.** An e-mail with a path, port or IP address after the @ is invalid; the phone number
  "420 123 456" is valid; names with accents such as "Matías Novák" are no longer taken for a
  company.
- **Monitor.** Pages whole customer cases on the server, keeps filters and page in the address, and
  searches faster.
- **Updates and backups.** Released `compose.yaml` names images by digest. A new version that does
  not start leaves the previous version running on the new schema and restores the backup only if
  that fails too. A failed or empty database dump never replaces a good backup and stops the update.
- **Usage history.** The daily cleanup sums usage older than 90 days into daily totals kept for three
  years and deletes old checkout events and expired monitor rows in batches.
- WordPress plugin 0.2.1 keeps the address of your own server when a key is refused.
- Security headers for the administration; its pages are always revalidated after a release.
- Migrations: `0037` adds the table `app.usage_daily` (additive).

## 0.1.11 — 2026-12-09

- **Billing address checked only without a delivery address.** A PSČ field can use the condition
  "Bez vyplněné doručovací adresy": it is checked only while no delivery PSČ is shown and filled
  in. A shop can then refuse a foreign billing address on its own, accept a foreign billing address
  with a Czech delivery address, and still refuse a foreign delivery address. A hidden delivery
  block (pickup point, unticked "different address") counts as no delivery address. The server
  accepts the condition only with a mapped delivery PSČ.
- Migrations: none.

## 0.1.10 — 2026-12-09

- **Refuse a foreign address.** A PSČ field with "Doručujeme jen v ČR" can also be set to
  "Zahraniční adresu nepustit". The checkout then stops every completion while the address looks
  foreign (a PSČ not starting 1–7, Slovak letters in the town, "Slovensko", or Slovakia chosen) and
  says "Doručujeme jen v ČR. Pro dokončení objednávky zadejte českou adresu." A Czech address goes
  through at once. Off by default; without it the first completion still stops once and the second
  goes through. If Checkdrop is down, the order goes through as with every other check.
- Website: English on the main address, Czech under `/cs/`, its own 404 page, a status link in the
  footers and a contact form that works without JavaScript.
- Migrations: `0036` adds the field option (off by default).

## 0.1.9 — 2026-12-06

- **Behind another proxy, set its address.** The web and server containers now share a dedicated
  `proxy` network with fixed addresses (`172.31.255.0/29`), so only the web container is trusted to
  pass on the visitor's address. An installation behind nginx or another proxy on the host must set
  `CHECKDROP_UPSTREAM_PROXY_IPS=172.31.255.1/32` in `.env`; otherwise all visitors share one
  address in rate limits. Installations that serve the domain directly need no change. If the range
  is taken on the host, the update rolls back; see "Behind another proxy" in
  `docs/self-hosting.md`.
- **Rate limits cannot be used to block valid shops.** Invalid or unknown API keys no longer use up
  the budget of verified clients. Each IPv4 address or IPv6 /64 gets at most 600 authentication
  attempts a minute and limited parallel key lookups; a flood of new addresses lets newcomers
  through instead of locking everyone out.
- **Administrator sign-in.** At most 8 passwords are checked at once (429 beyond that), failures are
  limited per account and client and per account in total, and the answers do not reveal whether
  an e-mail has an account. An attempt refused for capacity does not count against the account.
- **Form scanner.** Pages read when connecting a shop's form are parsed in a separate worker with
  time, size and depth limits, and every redirect is checked against private addresses again.
- Dependencies updated (Hono, Astro, jose, libphonenumber-js and others); `pnpm audit` reports no
  high or critical findings.
- Migrations: none.

## 0.1.8 — 2026-11-25

- **Village addresses without streets.** A street field can be set to "Doplňovat obec u adres bez
  ulic". When a customer types only the house number ("242", "č. p. 242", "242/3") and RÚIAN has
  exactly one address point with that number in the municipality, and it has no street, the
  checkout completes the field to the official form "Sudoměřice 242" (the part of the municipality
  and the number), shows what changed and offers to undo it. Carriers often refuse a bare number.
  Nothing changes when the match is ambiguous, the number belongs to a street or the PSČ differs.
  Off by default.
- **The official village form is accepted as typed.** "Sudoměřice 242" no longer triggers a
  suggestion to replace it with "242".
- API: address autocomplete may return the advice `address.village_street` with the completed
  `street_line`, and a suggestion without a street carries `village_street_line`. Both are
  additions; existing fields are unchanged.
- Migrations: `0035_village_street_fill` adds the field option. It is additive; existing
  configurations do not change.

## 0.1.7 — 2026-11-24

- **New checks take effect within ten minutes.** Browsers may keep using an older copy of the
  checkout script for at most five minutes while they fetch the new one (previously up to a day),
  so a check turned on right after a release, such as a required phone, applies to every visitor
  soon after. A day-old copy is still used when the server cannot be reached.
- Migrations: none.

## 0.1.6 — 2026-11-23

- **Required phone number.** A phone field can be set to "Vyžadovat platný telefon před odesláním":
  an empty phone, an e-mail address or an incomplete number stops the order with a message at the
  field. Czech, Slovak and foreign numbers with their dialling code always pass, formatted or not.
  The check runs in the browser only, so an unreachable Checkdrop never blocks an order. Off by
  default.
- **Saved configuration behaviour** in the administration now names every check that can stop an
  order (full name, phone, foreign address) instead of saying that nothing blocks.
- Migrations: `0034_required_phone_guard` adds the field option and the `checkdrop_phone` checkout
  reason. It is additive; existing configurations do not change.

## 0.1.5 — 2026-11-18

- **Licences:** the MIT licences name ECOZZ s.r.o., which operates Checkdrop, as the copyright
  holder. The name and logo stay with Aenze s.r.o.
- Migrations: none.

## 0.1.4 — 2026-11-18

- **Clearer messages.** API errors and the administration no longer mention a pilot; the monitor
  is called “Monitor” everywhere.
- **Updated components:** Caddy 2.11.9 in the web image, current dependencies.
- **Documentation** describes the product as it runs today: security, architecture, API, moving to
  a new server, error codes of the installer.
- Migrations: none.

## 0.1.3 — 2026-11-18

- **ARES always answers.** When the company fields already match the register, the form shows
  “Údaje firmy odpovídají ARES” instead of nothing.
- **No stale company list.** A slower answer for a shorter IČO no longer covers the result for the
  finished one.
- Migrations: none.

## 0.1.2 — 2026-11-18

- **Company names from ARES** come with single spaces; ARES keeps the registry's double spaces, such
  as `Example  s.r.o.`, which were copied into forms.
- **Name reminder** no longer mentions delivery (“Doplňte jméno i příjmení.”), so it fits any form,
  not only a checkout.
- Migrations: none.

## 0.1.1 — 2026-11-17

- **Separate API address.** `CHECKDROP_PUBLIC_API_URL` and `CHECKDROP_PUBLIC_ADMIN_URL` in `.env`
  give the API that shops embed and the administration different public addresses, for an
  installation behind its own proxy. Without them nothing changes: both use `CHECKDROP_PUBLIC_URL`.
- **First sign-in** says where the one-time setup code comes from (`./checkdrop setup-code`).
- Migrations: none.

## 0.1.0 — 2026-11-17

First open source release.

- **Run it yourself.** `install.sh` and `./checkdrop` install one installation on a server with
  Docker: secrets generated, HTTPS certificate, database, server, administration and jobs.
- **Automatic updates.** Daily check of the newest release, backup, update, health check and
  rollback; the administration shows the version and the result.
- **Administrator accounts.** Sign-in with e-mail and password, first account created with a
  one-time setup code, password reset on the server.
- **Czech and English.** The administration in both languages; the checkout script follows the
  shop page's language.
- **Same application everywhere.** Public addresses come from configuration; the administration and
  the marketing website are built separately.
- **Jobs inside the installation.** Czech addresses download right after installation and update
  monthly; old observations and sessions are cleaned up daily.
- **Foreign address warning** for shops that deliver only within Czechia.
- Migrations: `0030`–`0033` (domestic address flag, admin accounts, instance jobs).

## Before 0.1.0

Checkdrop was developed privately before the first open source release.
