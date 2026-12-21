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
| `ADMIN_STATS_SECRET` | Bearer secret for `/api/admin/stats` (falls back to `CLEANUP_CRON_SECRET`) |
| `EXTERNAL_EMAIL_WHITELIST` | Optional comma-separated outside emails allowed past the institutional-domain gate. Personal emails are NOT hardcoded in the bundle; the DB `allowed_external_emails` table remains authoritative for signups. Syncing revokes previously env-synced rows removed from this list. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push. Generate with `npx web-push generate-vapid-keys`. Exactly five fixed-template events are wired, all best-effort (delivery not guaranteed): host join alert via `POST /api/push/notify-join` (joiner display name + destination in the payload); member cancel alert via `POST /api/push/notify-cancel` (destination only, no host name); generic chat ping via `POST /api/push/notify-chat` (destination only, no sender name/message text, capped one per ride/recipient/10 minutes); departure reminders about 1h/15m before departure via `POST /api/cron/reminders` (destination + approximate minutes only; **only sent if the external scheduler below is configured — otherwise no reminders at all**); private route-alert matches via `POST /api/push/notify-route-alert` on ride creation (route only, no host name). `POST /api/push/send` is a separate service-role-only dispatch route, not used by these alerts. Tapping a push opens the ride it is about, whether the app was closed or already open in the background; the cancel alert is best-effort only, so a host cancellation does not guarantee joined members are notified. |
| `CRON_SECRET` | Bearer secret for `/api/admin/sync-whitelist` — the **only** credential that route accepts (no service-role fallback; 503 if unset). Must be set in Vercel before deploying |
| `REMINDERS_CRON_SECRET` | Bearer secret for `POST /api/cron/reminders` — the **only** credential that route accepts (no service-role fallback; 503 if unset). Departure reminders are best-effort and are **only sent if an external scheduler calls that route every ~5 minutes** with this secret: set it in Vercel **and** as the matching scheduler secret, and add the schedule (example workflow in section 5, "Departure reminders"). Until both are done, no reminders are sent. |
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
2. **GitHub Action fallback:** `.github/workflows/cleanup.yml` POSTs to `/api/cleanup` daily at 03:33 UTC; the endpoint expires rides past their window, purges old data, and syncs/revokes the external-email whitelist from `EXTERNAL_EMAIL_WHITELIST` (removing an address from the env revokes its synced row on the next cleanup run; `/api/admin/sync-whitelist` remains for an immediate manual sync). Needs the `LOOP_APP_URL` secret/variable (or `NEXT_PUBLIC_SITE_URL`) and the repo secret `CLEANUP_CRON_SECRET` matching the deployment. `CLEANUP_CRON_SECRET` is the only credential `/api/cleanup` accepts — there is no service-role fallback, and the route returns 503 if the secret is unset in Vercel — so set it in both Vercel and GitHub Actions before deploying. A 401 means the two values disagree (e.g. rotated in one place only) and stays 401 until they match again. A red run is actionable — check the workflow log for the HTTP status.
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

### Departure reminders (external scheduler required)

Departure reminders (best-effort push about 1 hour and about 15 minutes
before departure, destination + approximate minutes only) are sent by
`POST /api/cron/reminders`. Web Push cannot be sent from Postgres, so
pg_cron cannot do this: **an external scheduler must call the route every
~5 minutes** with `Authorization: Bearer $REMINDERS_CRON_SECRET`. The route
fails closed (503) until `REMINDERS_CRON_SECRET` is set in Vercel, and no
reminders are sent until both the secret and the schedule exist — copy in
the app and docs says exactly that. The route is deduped
(`departure_reminder_log`), so overlapping/retried calls do not double-send,
and it also purges expired route alerts / old dedupe logs opportunistically.

`.github/workflows/` is owner-managed; add a workflow like this example
(set the repo secret `REMINDERS_CRON_SECRET` to the same value as in Vercel,
and `LOOP_APP_URL` if not already set). Note GitHub's scheduled workflows
can be delayed or dropped under load — that is one reason reminders are
best-effort, not guaranteed:

```yaml
# .github/workflows/reminders.yml (example — owner adds this file)
name: Departure Reminders
on:
  schedule:
    - cron: "*/5 * * * *"
  workflow_dispatch:
jobs:
  reminders:
    runs-on: ubuntu-latest
    steps:
      - name: Call reminders endpoint
        env:
          LOOP_APP_URL: ${{ secrets.LOOP_APP_URL }}
          REMINDERS_CRON_SECRET: ${{ secrets.REMINDERS_CRON_SECRET }}
        run: |
          curl -fsS -X POST "${LOOP_APP_URL:-https://loop-app.runs-on.dev}/api/cron/reminders" \
            -H "Authorization: Bearer $REMINDERS_CRON_SECRET"
```

Manual check (503 = secret unset in Vercel, 401 = secret mismatch):

```bash
curl -X POST "https://loop-app.runs-on.dev/api/cron/reminders" \
  -H "Authorization: Bearer $REMINDERS_CRON_SECRET"
```

Route alerts need no scheduler: the host's client calls
`POST /api/push/notify-route-alert` right after ride creation and the
server re-derives matching private alerts (cap 5 active per student,
expire after their date). Expired alerts are reaped by the daily
`loop-purge-reminders` pg_cron job (03:40 UTC, from `20261128`, where
pg_cron is available) and opportunistically by the reminders route.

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

Every schema change is tracked in the production ledger table `supabase_migrations.schema_migrations` (53 migrations in the repo; verify the production ledger matches before quoting 53 as applied — any migration not yet in the ledger must be applied and recorded after merge, see the migration steps above). To inspect or extend it:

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
2. **Verify.** `pg_restore --list loop-prod-YYYYMMDD.dump | findstr /C:"TABLE DATA" ` — all 23 public tables plus the ledger must appear.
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

- Rotate `SUPABASE_SERVICE_ROLE_KEY`, `CLEANUP_CRON_SECRET`, `CRON_SECRET`, `REMINDERS_CRON_SECRET`, and `ADMIN_STATS_SECRET` immediately if exposed (rotate cron secrets in Vercel and in the matching scheduler/GitHub secret together, or the job starts failing with 401).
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
