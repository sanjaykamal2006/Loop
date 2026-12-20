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
| `CLEANUP_CRON_SECRET` | Bearer secret for `/api/cleanup` (the service-role key is accepted as a fallback bearer, matching `/api/admin/sync-whitelist`) |
| `ADMIN_STATS_SECRET` | Bearer secret for `/api/admin/stats` (falls back to `CLEANUP_CRON_SECRET`) |
| `EXTERNAL_EMAIL_WHITELIST` | Optional comma-separated outside emails allowed past the institutional-domain gate. Personal emails are NOT hardcoded in the bundle; the DB `allowed_external_emails` table remains authoritative for signups. Syncing revokes previously env-synced rows removed from this list. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push. Generate with `npx web-push generate-vapid-keys`. Dispatch is internal-only (`/api/push/send` accepts only the service-role key). |
| `DATABASE_URL` | Server-only direct Postgres URL for ops scripts/DB tests. Never expose to the browser. |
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
   `insert into supabase_migrations.schema_migrations(version, name, statements, statements_executed, statements_errors) values ('20261115_enum', '20261115_enumeration_and_profile_privacy.sql', 1, 1, 0);`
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

Migration `20261024_ride_lifecycle_and_privacy.sql` introduced real ride lifecycle maintenance. Rides whose `expires_at` has passed move to `ended` (visible in ride history), and rides older than 7 days are purged along with their messages. Three interchangeable paths — configure at least one:

1. **pg_cron (preferred):** the migration schedules `expire_old_loops()` every 15 minutes and `purge_old_data()` daily when the `pg_cron` extension is available. Verify after deployment:
   ```sql
   select jobname, schedule, active from cron.job;
   select status, count(*) from cron.job_run_details where jobname='loop-expire-rides' group by status;
   ```
2. **GitHub Action fallback:** `.github/workflows/cleanup.yml` POSTs to `/api/cleanup` daily at 03:33 UTC. Needs the `LOOP_APP_URL` secret/variable (or `NEXT_PUBLIC_SITE_URL`) and one of the repo secrets `CLEANUP_CRON_SECRET` or `SUPABASE_SERVICE_ROLE_KEY` (the route accepts both; the workflow retries with the service-role key after a 401, covering deployments where the cron secret was rotated without updating the repo secret). A red run is actionable — check the workflow log for the HTTP status.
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

Every schema change is tracked in the production ledger table `supabase_migrations.schema_migrations` (39 rows after the 2026-12-20 round-1 application; 40 migrations exist in the repo — the newest must be applied and recorded after merge, see the migration steps above). To inspect or extend it:

```bash
# What is recorded?
psql "$DATABASE_URL" -c "select version, name, statements_executed from supabase_migrations.schema_migrations order by version;"
```

- `statements_executed = 0` marks historical migrations applied before the ledger existed (verified by the schema-contract suite, not replayed).
- Apply new migrations to production one file at a time via the SQL editor (never replay history), then insert the ledger row as shown in section 4.
- CI and local verification run the full history against an empty PostgreSQL 17 database with `scripts/run-migrations.js`, so a fresh environment and production converge to the same final schema.

## 6b. Backup & Restore Drill (monthly, free tier)

1. **Dump.** From any machine with `psql`/`pg_dump` 17:
   `pg_dump "$DATABASE_URL" --schema=public --format=custom --file=loop-prod-YYYYMMDD.dump`
   (plus `--schema=supabase_migrations` for the ledger).
2. **Verify.** `pg_restore --list loop-prod-YYYYMMDD.dump | findstr /C:"TABLE DATA" ` — the 14 public tables plus the ledger must appear.
3. **Restore drill.** Spin up a scratch database (a local `postgres:17` container or the `embedded-postgres` npm package), restore with
   `pg_restore --clean --if-exists -d "$SCRATCH_URL" loop-prod-YYYYMMDD.dump`, then run
   `TEST_DATABASE_URL="$SCRATCH_URL" npm run test:db` — all 28 contract tests must pass against the restored data.
4. **Log the drill** (date, dump size, restore result) in this file or the team channel. If a step fails, treat it as a P2 incident.
5. Supabase's own automatic daily backups remain the first line of defense; this drill validates that a restore actually works.

## 6c. Incident Escalation ("red run")

- The **Uptime** GitHub Action (`/.github/workflows/uptime.yml`) checks `GET /api/keep-alive` every 15 minutes. A failure (non-2xx or missing `"status":"healthy"`) emails the repository owner automatically — do not silence notifications for this repo.
- **Paging:** if Vercel is down, check status.vercel.com; if Supabase is down, check status.supabase.com. Respond to a failed health check within 30 minutes during waking hours.
- **Degraded DB:** `/api/keep-alive` reports `status:"degraded"` when the DB RPC times out but the app is up. If two consecutive checks (30 min) report degraded, investigate the Supabase dashboard before restarting anything.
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

- Rotate `SUPABASE_SERVICE_ROLE_KEY`, `CLEANUP_CRON_SECRET`, and `ADMIN_STATS_SECRET` immediately if exposed.
- Update Vercel environment variables and redeploy after rotation.
- The Supabase publishable/anon key is public by design; RLS still applies to it.
- Never commit `.env` files or service-role keys. `npm run check:secrets` scans tracked code, Markdown, and `.env.example` (and never prints matched lines).

## 11. Known Constraint Debt

- `push_subscriptions` endpoint-allowlist CHECK and the `profiles`
  avatar/display-name CHECKs were added `NOT VALID`: they enforce every new
  write but existing rows were not re-checked. After confirming no legacy
  rows violate them, validate in a maintenance window:
  `ALTER TABLE public.push_subscriptions VALIDATE CONSTRAINT <name>;`
  (same pattern for `check_profiles_avatar_url_https` and
  `check_profiles_display_name_nonempty`).
- Duplicate pg_cron job pairs were observed in production
  (`expire-old-loops-job` vs `loop-expire-rides`, `purge-old-data-job` vs
  `loop-purge-old`). Keep one of each pair; verify with
  `select jobname, schedule, active from cron.job;` before disabling.
