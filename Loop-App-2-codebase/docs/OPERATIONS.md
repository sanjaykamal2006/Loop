# LOOP Operations Runbook

This document covers production operations for `https://loop-app.runs-on.dev` and the Supabase project backing it.

## 1. Environments

| Environment | URL / Target | Notes |
| :--- | :--- | :--- |
| Production | `https://loop-app.runs-on.dev` | Vercel, canonical repository |
| Legacy mirror | `https://loop-demo-app.vercel.app` | HTTP 308 redirect to production |
| Database | Supabase PostgreSQL 17 | Project ref `molpzciemegendacaglt` |
| Repository | `sanjaykamal2006/Loop` | App lives in `Loop-App-2-codebase/` |

## 2. Required Production Variables

| Variable | Purpose |
| :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase REST/Realtime endpoint |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public RLS-enforced key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key for account deletion, admin routes, and the shared rate limiter |
| `CLEANUP_CRON_SECRET` | Bearer secret for `/api/cleanup` — the **only** credential that route accepts (no service-role fallback; 503 if unset). Must be set in Vercel **and** as the matching GitHub Actions secret before deploying, or the cleanup Action fails |
| `ADMIN_STATS_SECRET` | Bearer secret for `/api/admin/stats` — **required, dedicated** (no fallback to `CLEANUP_CRON_SECRET`; 503 if unset). Set in Vercel before deploying |
| `ADMIN_REPORTS_SECRET` | Bearer secret for `GET`/`POST /api/admin/reports` (report review queue) — **required, dedicated** (no fallback to any cron/admin secret; 503 if unset). Use a different value from `ADMIN_STATS_SECRET`; set in Vercel before deploying |
| `EXTERNAL_EMAIL_WHITELIST` | Optional comma-separated outside emails allowed past the institutional-domain gate. Personal emails are NOT hardcoded in the bundle; the DB `allowed_external_emails` table remains authoritative for signups. Syncing revokes previously env-synced rows removed from this list and bans those existing auth users (login denied; re-adding unbans). Manual/seeded rows are never touched by sync. Institutional accounts are never locked out. See "Whitelist revocation" in section 5. |
| `EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE` | Set to `true` **only** when intentionally emptying `EXTERNAL_EMAIL_WHITELIST` to revoke every env-synced external account. Without it, an empty env list with synced rows present fails the sync (revokes/bans nobody) instead of silently wiping or silently keeping them |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push. Generate with `npx web-push generate-vapid-keys`. Fixed-template events are wired, all best-effort (delivery not guaranteed), actor-triggered pushes block-filtered: host join alert via `POST /api/push/notify-join` (joiner display name + destination in the payload); member cancel alert via `POST /api/push/notify-cancel` (destination only, no host name); generic chat ping via `POST /api/push/notify-chat` (destination only, no sender name/message text, capped one per ride/recipient/10 minutes); departure reminders about 1h/15m before departure via `POST /api/cron/reminders` (destination + approximate minutes only; **sent by the repo scheduler workflow `.github/workflows/reminders.yml` once `REMINDERS_CRON_SECRET` is set in Vercel + GitHub — otherwise no reminders at all**); private route-alert matches via `POST /api/push/notify-route-alert` on ride creation/return trip/edit into a match (route only, no host name); host ride-update ping via `POST /api/push/notify-ride-update` on host edit/return-trip announcement (destination only, plus the phone-sharing-reset fact when it happened, capped one per ride/recipient/10 minutes). `POST /api/push/send` is a separate service-role-only dispatch route, not used by these alerts. Tapping a push opens the ride it is about, whether the app was closed or already open in the background; the cancel alert is best-effort only, so a host cancellation does not guarantee joined members are notified. |
| `CRON_SECRET` | Bearer secret for `/api/admin/sync-whitelist` — the **only** credential that route accepts (no service-role fallback; 503 if unset). Must be set in Vercel before deploying |
| `REMINDERS_CRON_SECRET` | Bearer secret for `POST /api/cron/reminders` — the **only** credential that route accepts (no service-role fallback; 503 if unset). Departure reminders are best-effort. The scheduler workflow is **in this repo** (`.github/workflows/reminders.yml`, every ~5 minutes); the remaining owner step is setting this secret in Vercel **and** as the matching GitHub Actions secret. Until both are set, no reminders are sent. Production delivery is unverified from the tree — verify with the manual check in section 5. |
| `NEXT_PUBLIC_SITE_URL` | Canonical public origin for robots/sitemap/OpenGraph |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | Support/grievance email shown in the Terms modal, Privacy surfaces, and the /terms and /privacy pages (there is no in-app Help surface) |
| `DATABASE_URL` | Server-only direct Postgres URL for manual ops (`psql`/`pg_dump`, ledger checks). The app itself never reads it, and DB tests deliberately use `TEST_DATABASE_URL` instead so a production string can never be picked up by tests. Never expose to the browser. |
| `ASSETLINKS_SHA256` | Optional Android TWA signing fingerprints |
| `NEXT_PUBLIC_PACKAGE_NAME` | Optional TWA package name |

Do not add Upstash variables. Rate limiting is backed by the `rate_limits` table and `check_rate_limit()` RPC, with an in-memory fallback when the database is unavailable.

## 3. Deploying

1. Make changes in `Loop-App-2-codebase/`.
2. Run the local gates:
   ```bash
   npm run lint
   npm run typecheck
   npm run test:run
   npm run test:coverage
   npm run build
   npm run test:e2e
   ```
3. Commit on a branch and open a pull request; CI (Node 24, Postgres 17) must be green.
4. Merge to `main`.
5. Wait for the Vercel production deployment to reach `Ready`.
6. Run the live checks in section 8.

## 4. Database Migrations

Migrations live in `supabase/migrations/` and are applied in filename order.

Every applied migration must be recorded in the production ledger
`supabase_migrations.schema_migrations` (see section 6a). To apply a new
migration to production:

1. Apply only the new file (never replay history): paste it in the Supabase
   SQL editor, then record it in the ledger. Ledger `version` is the first
   14 characters of the filename and `name` is the full filename, e.g.
   `insert into supabase_migrations.schema_migrations(version, name, statements, statements_executed, statements_errors) values ('20261115_enume', '20261115_enumeration_and_profile_privacy.sql', 1, 1, 0);`
2. Confirm the expected objects exist:
   ```sql
   select relname, relrowsecurity
   from pg_class
   where relnamespace = 'public'::regnamespace and relkind = 'r'
   order by relname;
   ```
3. Re-run the read-only contract tests with a non-production database:
   ```bash
   $env:TEST_DATABASE_URL="postgresql://..."; npm run test:db
   ```

Do not run the contract suite against the production database; it is read-only but still unnecessary.

`20261122_shared_driver_phone.sql` is coupled to its app release: it replaces the shared-directory plate with the driver phone number and changes the `add_shared_trusted_driver` argument name, so the old app breaks against the new schema and the new app breaks against the old schema — there is no compatibility window in either direction. Apply the migration and deploy the matching app in the same release, migration first; only the shared directory errors between the two steps.

### Shared Rate Limiter

Migration: `supabase/migrations/20261022_shared_rate_limits.sql`

Expected production shape:

- `public.rate_limits` exists with primary key `key` and index `rate_limits_reset_at_idx`.
- RLS is enabled and there are **zero** policies. This is intentional: all client roles are denied.
- `anon` and `authenticated` have no table privileges.
- `public.check_rate_limit(text, integer, integer)` is `SECURITY DEFINER`, has `search_path = public`, and is executable only by `service_role`.
- Expired rows are deleted opportunistically by the RPC (at most 25 rows per call, ~5% of calls).

Verify permissions after applying:

```sql
select
  has_table_privilege('anon', 'public.rate_limits', 'SELECT') as anon_can_read,
  has_function_privilege('anon', 'public.check_rate_limit(text, integer, integer)', 'EXECUTE') as anon_can_execute,
  has_function_privilege('service_role', 'public.check_rate_limit(text, integer, integer)', 'EXECUTE') as service_can_execute;
```

Expected: `false, false, true`.

## 5. Routine Maintenance

### Keep-alive

`.github/workflows/keep-alive.yml` runs every two days and pings the Supabase REST endpoint to prevent inactivity pausing. It reads the publishable key from repository secrets or variables; set `NEXT_PUBLIC_SUPABASE_ANON_KEY` (secret or variable) if the workflow reports a missing key.

### Uptime

`.github/workflows/uptime.yml` runs every 15 minutes and requires HTTP 2xx plus `"status":"healthy"` from `/api/keep-alive`. Investigate a red run before the next deployment.

### Ride lifecycle & data purge

Migration `20261024_ride_lifecycle_and_privacy.sql` introduced real ride lifecycle maintenance. Rides whose `expires_at` has passed move to `ended` (visible in ride history). Purge is departure-based: rides and their messages are purged 7 days after the scheduled departure time — a cancelled ride is kept until departure + 7 days, not purged 7 days after cancellation. Expected-fare posts are purged after 30 days. This is a scheduled-job mechanism, not a guarantee: if pg_cron and the Action both stop running, data remains past those periods. Three paths that expire rides and purge old data — configure at least one. They are not identical in timing: pg_cron expires every 15 minutes, while the GitHub Action / manual call only runs when triggered (daily for the Action), so expired rides can linger up to a day on the fallback alone:

1. **pg_cron (preferred):** the migration schedules `expire_old_loops()` every 15 minutes and `purge_old_data()` daily when the `pg_cron` extension is available. Verify after deployment:
   ```sql
   select jobname, schedule, active from cron.job;
   select status, count(*) from cron.job_run_details where jobname='loop-expire-rides' group by status;
   ```
2. **GitHub Action fallback:** `.github/workflows/cleanup.yml` POSTs to `/api/cleanup` daily at 03:33 UTC; the endpoint expires rides past their window, purges old data (including `purge_old_reports`: resolved reports >90 days after resolution, unresolved >180 days after filing; `purge_trust_data`: trust points expired +90 days, notifications/participation older than 180 days), expires stale waiting-list offers and promotes the next person (`expire_waitlist_offers` — promotion is otherwise opportunistic on ride touch), drains the notification push outbox, and syncs/revokes the external-email whitelist from `EXTERNAL_EMAIL_WHITELIST` (never unbanning a moderation-sanctioned user) (removing an address from the env revokes its synced row **and bans that existing auth user** on the next cleanup run; `/api/admin/sync-whitelist` remains for an immediate manual sync). Needs the `LOOP_APP_URL` secret/variable (or `NEXT_PUBLIC_SITE_URL`) and the repo secret `CLEANUP_CRON_SECRET` matching the deployment. `CLEANUP_CRON_SECRET` is the only credential `/api/cleanup` accepts — there is no service-role fallback, and the route returns 503 if the secret is unset in Vercel — so set it in both Vercel and GitHub Actions before deploying. A 401 means the two values disagree (e.g. rotated in one place only) and stays 401 until they match again. A red run is actionable — check the workflow log for the HTTP status.
3. **Manual:** trigger the workflow from the Actions tab, or call the endpoint yourself:
   ```bash
   curl -X POST "https://loop-app.runs-on.dev/api/cleanup" \
     -H "Authorization: Bearer $CLEANUP_CRON_SECRET"
   ```
   The endpoint is IP rate-limited (10 requests / 10 min) ahead of the bearer check.

Verify lifecycles are being applied (a healthy project shows few stuck `open` rows with past `expires_at`):

```sql
select status, count(*) from public.loops group by status order by status;
select count(*) from public.loops where expires_at < now() and status in ('open','started','active','in_progress');
```

### Departure reminders (scheduler workflow in repo; secrets are the owner step)

Departure reminders (best-effort push about 1 hour and about 15 minutes
before departure, destination + approximate minutes only) are sent by
`POST /api/cron/reminders`. Web Push cannot be sent from Postgres, so
pg_cron cannot do this. The scheduler **is in this repo**:
`.github/workflows/reminders.yml` runs every ~5 minutes
(`*/5 * * * *`, plus `workflow_dispatch`) and POSTs to
`${LOOP_APP_URL:-https://loop-app.runs-on.dev}/api/cron/reminders` with
`Authorization: Bearer $REMINDERS_CRON_SECRET`. There is no workflow
left to add. The remaining owner steps are secrets only:

1. Set `REMINDERS_CRON_SECRET` in Vercel (the route fails closed with
   503 until it is set there; it is the only credential the route
   accepts).
2. Set the same value as the GitHub Actions repo secret
   `REMINDERS_CRON_SECRET` (and `LOOP_APP_URL` if the production origin
   ever differs from the workflow default).
3. Redeploy, then verify (below). Until both secrets exist, no
   reminders are sent; copy in the app and docs says exactly that.
   Production delivery is **unverified from the tree** — a green
   workflow run plus a received reminder on a real device is the proof,
   not the presence of the workflow file.

Note GitHub's scheduled workflows can be delayed or dropped under load
— that is one reason reminders are best-effort, not guaranteed. The
route is deduped (`departure_reminder_log`), so overlapping/retried
calls do not double-send, and it also purges expired route alerts /
old dedupe logs opportunistically.

Manual check (503 = secret unset in Vercel, 401 = secret mismatch):

```bash
curl -X POST "https://loop-app.runs-on.dev/api/cron/reminders" \
  -H "Authorization: Bearer $REMINDERS_CRON_SECRET"
```

Route alerts need no scheduler: the host's client calls
`POST /api/push/notify-route-alert` after ride creation, return-trip
creation, or an edit into a matching route/date, and the server
re-derives matching private alerts (cap 5 active per member, expire
after their date; ≤2,000 candidates/date, ≤50 recipients earliest-set,
≤1 push per host/owner/date/24h, block pairs excluded; the host is
told neither who nor how many). Expired alerts are reaped by the daily
`loop-purge-reminders` pg_cron job (03:40 UTC, from `20261128`, where
pg_cron is available) and opportunistically by the reminders route.

### Report review queue (rider + shared-driver reports)

Reports are reviewed best-effort through a real admin queue — there is
no SLA and no promised timeline/action/reply in user-facing copy, but
the queue must actually be worked or that copy becomes a lie. **Check
it at least weekly** (and after any report-related complaint).

Auth: `Authorization: Bearer $ADMIN_REPORTS_SECRET` (dedicated secret,
required in Vercel, no fallback; 503 if unset, 401 on mismatch). The
route is IP rate-limited (10 requests / 10 min) ahead of the bearer
check. `GET` returns oldest first: `user_reports` (withdrawn reports
excluded), `driver_reports`,
`hidden_drivers` (listings currently hidden, including ones whose
reports aged out — they stay hidden until restored/removed or the
adder deletes them), `recent_warnings`, `active_sanctions`, and
`people` (display name/reg-no for everyone named). Reports are
co-rider-only (both present at departure, only once the ride has ended or
2 hours after departure, up to 30 days after; cancelled/ended-early rides
never count; undoable);
5 distinct reporters across at least 3 rides (at most 2 per ride) issue a warning automatically and notify the
reporters — check `recent_warnings` before deciding on a ban. `limit` defaults to 50, caps at 100 per list; `truncated`
flags a capped list. Retention is automatic (`purge_old_reports`,
daily pg_cron where available and via `/api/cleanup`): resolved
reports purged 90 days after resolution, unresolved 180 days after
filing; purging never unhides a listing.

```bash
# Queue: open reports + hidden listings (status=open|resolved|all)
curl -s "https://loop-app.runs-on.dev/api/admin/reports?status=open&limit=50" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET"

# Resolve a rider report (resolution: actioned | dismissed)
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"resolve_user_report","reportId":"<uuid>","resolution":"actioned"}'

# Moderate a driver listing (driverAction: restore | remove | keep_hidden)
# restore = unhide + resolve its open reports as restored
# remove  = delete listing (votes cascade; reports detach, reasons scrub)
# keep_hidden = stays hidden, open reports resolved as dismissed
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"moderate_driver","driverId":"<uuid>","driverAction":"restore"}'

# Per-report driver entry point (resolution: restored | removed | dismissed);
# delegates to listing moderation while the listing exists
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"resolve_driver_report","reportId":"<uuid>","resolution":"dismissed"}'

# Ban a user (DB sanction freeze + Auth ban; days optional, omit = indefinite)
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"ban_user","userId":"<uuid>","reason":"<short reason>"}'

# Lift a ban (clears sanction; Auth unban only if no sanction remains —
# whitelist sync still re-bans a revoked external account)
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"lift_ban","userId":"<uuid>"}'

# Run the retention purge now
curl -s -X POST "https://loop-app.runs-on.dev/api/admin/reports" \
  -H "Authorization: Bearer $ADMIN_REPORTS_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"action":"purge"}'
```

Notes: the first driver report hides a listing immediately, before
any review; driver reports are capped at 3 per reporter per 24h.
Deleting and re-adding the same driver starts a fresh visible listing
(no report linkage is retained) — if the same number keeps reappearing
in the queue, that is the known residual, not a queue bug. Treat queue
output as personal data (names, reg-nos, report notes/reasons, driver
phone numbers): do not paste it into public issues or chats.

### Whitelist revocation (external accounts)

Removing an external address now cuts the existing account, not just
future signups: `/api/auth/validate-email` denies login for a revoked
external address, the app session check signs a revoked account out on
load, and whitelist sync (admin route `POST /api/admin/sync-whitelist`
with `CRON_SECRET`, and every scheduled `/api/cleanup` run) bans auth
users whose external email is no longer allowed and unbans re-allowed
ones. Institutional-domain accounts (`@vitapstudent.ac.in`,
`@vitap.ac.in`) are never banned or locked out by whitelist changes.
Moderation sanctions outrank the whitelist: sync Auth-bans a
sanctioned user (even institutional/allowed) and never unbans them;
lift sanctions only via `lift_ban` above. An already-issued access
token remains usable until expiry (~1h) for reads, but the DB
sanction freeze blocks participation writes immediately.

Runbook:

1. **Pre-deploy check (before shipping any whitelist/sync change):**
   list current external accounts and confirm every one that should
   keep access is in `EXTERNAL_EMAIL_WHITELIST` or has a manual
   `allowed_external_emails` row — anyone missing will be banned at
   the first sync/cleanup after deploy:
   ```sql
   select email, description, created_at
   from public.allowed_external_emails order by email;
   ```
   Cross-check against Auth users with non-institutional emails in
   the Supabase dashboard (Authentication → Users).
2. **Revoke one address:** remove it from `EXTERNAL_EMAIL_WHITELIST`
   in Vercel, redeploy, then run an immediate sync
   (`POST /api/admin/sync-whitelist` with `CRON_SECRET`) or wait for
   the daily cleanup. Verify the row is gone and the user shows as
   banned in the dashboard. Re-adding the address + sync unbans.
3. **Manual rows** (any `allowed_external_emails` row not synced from
   env, e.g. the seeded founder row) are never deleted by sync.
   Deleting a manual row denies login immediately; the next
   sync/cleanup bans the auth user. Note the reverse trap: if the
   address is still in the env list, the next sync re-adds the row —
   remove it from env first.
4. **Emptying the list:** an empty `EXTERNAL_EMAIL_WHITELIST` with
   synced rows present **fails** the sync (revokes/bans nobody) unless
   `EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE=true` is set in
   Vercel. Set that flag only for an intentional full revocation,
   sync, verify, then unset it so a future misconfiguration cannot
   wipe everyone silently.
5. **Residual:** a ban does not invalidate an already-issued access
   token; it stays usable until expiry (~1 hour), so a revoked user
   with a live token keeps API/RLS access for up to ~1h even though
   the app signs them out on load. Do not use Auth bans as a separate
   moderation tool for whitelisted externals — sync owns ban state
   for external accounts and will lift a manual ban on re-allow.

### Database bloat

Run `VACUUM (ANALYZE)` during a low-traffic window, for example from the SQL editor:

```sql
vacuum (analyze) public.loops;
vacuum (analyze) public.messages;
vacuum (analyze) public.profiles;
vacuum (analyze) public.rate_limits;
```

Supabase performs autovacuum automatically; manual runs are only for reclaiming space or refreshing planner statistics after large deletes.

### Dependency updates

Dependabot opens pull requests for npm and GitHub Actions updates. Security updates should be merged after the normal gate suite passes.

## 6. Observability

- **Client errors:** `POST /api/telemetry` writes structured JSON to server logs. Payloads are size-capped and deduplicated client-side to avoid floods.
- **Client error aggregation:** global `error` / `unhandledrejection` listeners in `clientTelemetry.installGlobalErrorHandlers()` forward every failure React boundaries cannot see (async listeners, timers, promises) to the same capped, deduplicated telemetry channel. First-party only — no third-party or paid monitoring service.
- **Server logs:** Vercel function logs contain the same structured entries.
- **Browser diagnostics:** `window.__LOOP_DIAGNOSTICS__()` returns the local 20-entry ring buffer. `sessionStorage["loop_last_crash"]` stores the most recent unhandled error.
- **Security scanning:** CodeQL runs on pushes and pull requests. Dependabot covers npm and Actions.

## 6a. Migration Ledger

Every schema change is tracked in the production ledger table `supabase_migrations.schema_migrations` (64 migrations in the repo — latest `20261141_advisor_anon_revoke.sql`, then `20261140_delete_avatar_trigger.sql`, `20261139_fresh5.sql`, `20261138_security7.sql`, `20261136`/`20261137` fresh4, `20261133_profile_privacy_pii.sql`, `20261134_participation_trust.sql`, `20261135_waitlist_chat.sql`, no `20261131`; verify the production ledger matches before quoting 64 as applied — any migration not yet in the ledger must be applied and recorded after merge, see the migration steps above). To inspect or extend it:

```bash
# What is recorded?
psql "$DATABASE_URL" -c "select version, name, statements_executed from supabase_migrations.schema_migrations order by version;"
```

- `statements_executed = 0` marks historical migrations applied before the ledger existed (verified by the schema-contract suite, not replayed).
- Apply new migrations to production one file at a time via the SQL editor (never replay history), then insert the ledger row as shown in section 4.
- CI and local verification run the full history against an empty PostgreSQL 17 database with `scripts/run-migrations.js`. That does **not** make a fresh environment and production fully converge: production carries residuals a fresh replay does not reproduce — `supabase_admin`-owned default privileges that could not be changed from the SQL editor (permission denied), so future public tables created by `supabase_admin` would inherit the old defaults (section 11). The earlier residuals are resolved in production: all `NOT VALID` constraints were validated (0 unvalidated remain in production; a fresh replay still creates them `NOT VALID` by design, so fresh and production differ there), and the duplicate pg_cron job pairs were removed, leaving exactly 3 active jobs at that time (unconfirmed-user cleanup every 5 minutes, ride expiry every 15 minutes, daily purge at 03:33 UTC); migration `20261128` additionally schedules `loop-purge-reminders` daily at 03:40 UTC where pg_cron is available (expired route alerts + old dedupe logs), so expect 4 active jobs after it is applied. Treat fresh-vs-production as close, not identical, and verify production directly.

## 6b. Backup & Restore Drill (monthly, free tier)

1. **Dump.** From any machine with `psql`/`pg_dump` 17:
   `pg_dump "$DATABASE_URL" --schema=public --format=custom --file=loop-prod-YYYYMMDD.dump`
   (plus `--schema=supabase_migrations` for the ledger).
2. **Verify.** `pg_restore --list loop-prod-YYYYMMDD.dump | findstr /C:"TABLE DATA" ` — all 29 public tables (count verified after `20261139` on a fresh scratch DB: 29 public tables, RLS 29/29, 62 public policies; 64 migrations after `20261141`) plus the ledger must appear.
3. **Restore drill.** Spin up a scratch database (a local `postgres:17` container or the `embedded-postgres` npm package), restore with
   `pg_restore --clean --if-exists -d "$SCRATCH_URL" loop-prod-YYYYMMDD.dump`, then run
   `TEST_DATABASE_URL="$SCRATCH_URL" npm run test:db` — all DB contract tests must pass against the restored data.
4. **Log the drill** (date, dump size, restore result) in this file or the team channel. If a step fails, treat it as a P2 incident.
5. Do not assume Supabase automatic backups exist on the current plan — verify backup/PITR availability and retention in the Supabase dashboard for this project; on plans without them, this manual dump is the only backup. Either way, this drill validates that a restore actually works.

## 6c. Incident Escalation ("red run")

- The **Uptime** GitHub Action (`/.github/workflows/uptime.yml`) checks `GET /api/keep-alive` every 15 minutes. A failure (non-2xx or missing `"status":"healthy"`) emails the repository owner automatically — do not silence notifications for this repo.
- **Paging:** if Vercel is down, check status.vercel.com; if Supabase is down, check status.supabase.com. Respond to a failed health check within 30 minutes during waking hours.
- **Unhealthy DB:** `/api/keep-alive` has no "degraded" state. It reports `status:"healthy"` (200) only when the DB round-trip succeeds; on RPC timeout/failure it reports `status:"unhealthy"` with HTTP 503 (and `status:"error"`/500 on an unexpected exception, `status:"rate_limited"`/429 past the per-IP cap). A red uptime run therefore means the DB check genuinely failed — investigate the Supabase dashboard before restarting anything.
- **Rate-limit false positives:** the health endpoint allows 30 requests / 5 min per IP. If the uptime check hits 429, extend the window in `src/app/api/keep-alive/route.ts` rather than disabling rate limiting.

## 7. Security Headers

CSP is generated per request in `src/proxy.ts` with a nonce and a JSON-LD SHA-256 hash. Do not add a static `Content-Security-Policy` to `next.config.ts`; two policies are intersected by the browser and the static one would block nonce-bearing scripts.

Static headers in `next.config.ts`: HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP, and CORP.

## 8. Post-deploy Verification

```bash
# Headers and CSP
curl -sSI https://loop-app.runs-on.dev/ | findstr /I "content-security-policy strict-transport cross-origin"

# Health
curl -sS https://loop-app.runs-on.dev/api/keep-alive

# Canonical + structured data + screenshot noindex
curl -sS https://loop-app.runs-on.dev/ | findstr /I "canonical application/ld+json noindex"

# Rate-limit response
curl -sS -X POST https://loop-app.runs-on.dev/api/telemetry -H "Content-Type: application/json" -d "{\"message\":\"deploy-check\"}"
```

Also verify that HTML script tags carry a nonce matching the response header, and that the page renders without CSP violations in the browser console.

## 9. Rollback

1. In Vercel, promote the last known-good deployment.
2. Revert the corresponding commit if the bad change is already merged.
3. Do not roll back a database migration destructively. Add a forward migration instead.
4. Re-run the uptime workflow and the checks in section 8.

## 10. Access and Secrets

- Rotate `SUPABASE_SERVICE_ROLE_KEY`, `CLEANUP_CRON_SECRET`, `CRON_SECRET`, `REMINDERS_CRON_SECRET`, `ADMIN_STATS_SECRET`, and `ADMIN_REPORTS_SECRET` immediately if exposed (rotate cron secrets in Vercel and in the matching scheduler/GitHub secret together, or the job starts failing with 401). `ADMIN_STATS_SECRET` and `ADMIN_REPORTS_SECRET` are required and dedicated — there is no fallback to `CLEANUP_CRON_SECRET`, so an unset one means that admin route returns 503, not that it silently accepts another secret.
- Update Vercel environment variables and redeploy after rotation.
- The Supabase publishable/anon key is public by design; RLS still applies to it.
- Never commit `.env` files or service-role keys. `npm run check:secrets` scans tracked code, Markdown, and `.env.example` (and never prints matched lines).

## 11. Known Constraint Debt (current state)

- `NOT VALID` constraints: resolved in production. All 25 previously
  unvalidated constraints were checked (0 violating rows) and validated on
  2026-12-21; 0 unvalidated constraints remain in production. A fresh
  migration replay still creates them `NOT VALID` by design (enforced on new
  writes, existing rows unchecked), so a fresh database showing `NOT VALID`
  constraints is expected and is not production debt. Any future migration
  that adds a `NOT VALID` constraint must be validated in production after
  confirming no legacy rows violate it:
  `ALTER TABLE public.<table> VALIDATE CONSTRAINT <name>;`
- Duplicate pg_cron jobs: resolved in production on 2026-12-21. The duplicate
  5-minute expiry and 03:00 UTC purge jobs were unscheduled, leaving exactly
  3 active jobs at that time: unconfirmed-user cleanup every 5 minutes, ride
  expiry every 15 minutes, and daily purge at 03:33 UTC. Migration
  `20261128` adds a fourth, `loop-purge-reminders` (daily 03:40 UTC, expired
  route alerts + old reminder/alert dedupe logs) where pg_cron is available.
  Verify with `select jobname, schedule, active from cron.job;` — more than
  those 4 active jobs (3 before `20261128` is applied) means duplicates have
  crept back.
- `supabase_admin`-owned default privileges could not be changed from the
  SQL editor (permission denied); future public tables created by
  `supabase_admin` would inherit the old defaults. This is the one remaining
  known residual. A fresh replay does not reproduce it — see section 6a.
  After creating any public table via the dashboard, check its grants and
  RLS manually before use.
