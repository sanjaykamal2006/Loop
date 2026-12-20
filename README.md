<div align="center">

<img src="./public/logo.png" width="80" alt="LOOP Logo" style="border-radius: 20px;" />

# LOOP — Campus Ride Coordination for VIT-AP

[![CI](https://github.com/sanjaykamal2006/Loop/actions/workflows/ci.yml/badge.svg)](https://github.com/sanjaykamal2006/Loop/actions/workflows/ci.yml)
[![Live Web App](https://img.shields.io/badge/Production-loop--app.runs--on.dev-FFC554?style=for-the-badge&logoColor=black)](https://loop-app.runs-on.dev)

A mobile-first web app for **VIT-AP University** students to coordinate shared autos/cabs: post a ride, join one, chat with co-riders, and split the fare estimate — instead of burying requests in WhatsApp groups.

</div>

> **This README is the single source of truth.** The app code lives in [`Loop-App-2-codebase/`](./Loop-App-2-codebase/); its README is just a pointer back here. Operations detail is in [`Loop-App-2-codebase/docs/OPERATIONS.md`](./Loop-App-2-codebase/docs/OPERATIONS.md), architecture notes in [`Loop-App-2-codebase/ARCHITECTURE.md`](./Loop-App-2-codebase/ARCHITECTURE.md), and the Android TWA build in [`Loop-App-2-codebase/BUILD.md`](./Loop-App-2-codebase/BUILD.md). Environment variables are documented in [`Loop-App-2-codebase/.env.example`](./Loop-App-2-codebase/.env.example) — that file, not this README, is the canonical env list.

---

## What it does

- **Rides ("loops"):** create/join/leave/edit shared rides with capacity, departure time, vehicle type, and an optional female-only flag. The home feed paginates (30 per page, "Load more"); joined rides are fetched separately so chats don't disappear when a ride leaves the feed window.
- **Realtime chat** per ride (Supabase Realtime), with read state synced server-side.
- **Ride-wants board:** signal demand for a destination; the board shows aggregate counts only (groups of 1 stay hidden — a solo request is not anonymous, so it is not shown).
- **Fare split estimate:** exact whole-rupee allocation (e.g. ₹100 ÷ 3 = ₹34 + ₹33 + ₹33). It is display math only — Loop does not collect, track, or settle payments.
- **Emergency contacts + SOS composer:** SOS **composes** a message (ride details + a one-time GPS pin) to **one** selected contact and opens WhatsApp/SMS/the dialer — **you still have to hit send**. There is no live location tracking, no background tracking, and no automatic dispatch. WhatsApp needs internet; SMS and calls work without data.
- **Trusted drivers:** a private, owner-only list of driver contacts you save yourself. Loop does **not** verify drivers.
- **Female-only rides** rely on self-reported gender (Loop does not verify it) plus database guards (non-female users can't see/join them; a host can't flip a ride to female-only after others have joined).
- **Push notifications:** users can enable Web Push in their profile. Dispatch is internal-only: `POST /api/push/send` accepts only the service-role key, so ordinary users cannot send pushes to each other. Requires VAPID env vars (see `.env.example`).
- **Single campus:** VIT-AP only. A campus-config file exists, but multi-campus is not a shipped feature.

## How it works

- **Stack:** Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS 4, Supabase (Postgres + Auth + Realtime + Storage), deployed on Vercel.
- **Auth:** institutional email domains only (`@vitapstudent.ac.in`, `@vitap.ac.in`), enforced client-side, at `/api/auth/validate-email`, and by a Postgres trigger on `auth.users`. Plus-addressing is rejected. A small external whitelist (`allowed_external_emails`, synced from the `EXTERNAL_EMAIL_WHITELIST` env var — removing an address from the env revokes its synced row) covers approved non-institutional addresses.
- **Database:** 14 public tables, RLS enabled on all 14, 37 RLS policies, 40 migrations in `Loop-App-2-codebase/supabase/migrations/`. Non-members can only see **live** rides and their rosters; creators/members keep access to their own rides in any state. Co-member profile visibility expires 7 days after a ride ends. Phone numbers live only in `profile_contacts` behind contact gating — the legacy `profiles.phone_number` column is forced NULL.
- **Rate limiting:** Postgres-backed (`rate_limits` table + service-role-only `check_rate_limit()` RPC), with an in-memory fallback if the DB is unreachable. No Upstash/Redis.
- **Cleanup:** rides expire to `ended` after their window and are purged after 7 days, via pg_cron in the database and/or the `Daily Ride Cleanup` GitHub Action calling `POST /api/cleanup`.
- **Security headers:** per-request CSP nonce from `src/proxy.ts`; static HSTS/frame/content-type headers in `next.config.ts`. Admin/cron routes fail closed and compare bearer secrets in constant time.

### API routes (`Loop-App-2-codebase/src/app/api/`)

| Route | Purpose |
| :--- | :--- |
| `GET /api/keep-alive` | Health check with DB round-trip; 503 when the DB is unreachable |
| `POST /api/auth/validate-email` | Pre-signup email/domain validation |
| `POST /api/account/delete` | Authenticated account deletion: cancels/detaches rides, scrubs messages and avatar objects, deletes profile + auth user |
| `GET /api/admin/stats` | Bearer-secret admin metrics |
| `POST /api/admin/sync-whitelist` | Bearer-secret whitelist sync (upsert + revocation) |
| `POST /api/cleanup` | Bearer-secret ride expiry/purge |
| `POST /api/push/send` | **Service-role only** push dispatch |
| `POST /api/telemetry` | Capped first-party client-error ingest (server logs only) |

## Accessibility

Ride cards are keyboard-operable (focusable, Enter/Space, visible focus ring), and primary touch targets (modal close, header, clear-search, remove-member, load-more) are at least 44px. Axe checks run in e2e on login, signup, and the signed-in home feed. **Loop does not claim full WCAG compliance:** the axe `color-contrast` rule is currently disabled because parts of the palette (dot-matrix canvas, muted text) are known not to meet AA contrast yet.

## Development

Prerequisites: **Node.js ≥22.12** (CI uses Node 24), npm 10+. A Supabase project (or local Postgres 17 for DB tests).

```bash
git clone https://github.com/sanjaykamal2006/Loop.git
cd Loop/Loop-App-2-codebase
npm ci
cp .env.example .env.local   # fill in your own Supabase values
npm run dev
```

### Verification (same gates as CI)

```bash
npm run verify:deps     # dependency tree integrity
npm run check:secrets   # scans tracked code, Markdown and .env.example; never prints matched lines
npm run lint
npm run typecheck       # app + tests
npm run test:run        # unit/component/API tests (DB integration tests skip without TEST_DATABASE_URL)
npm run test:coverage
npm run build
npm run test:e2e        # Playwright + axe (mocked Supabase)
```

Database tests need a scratch Postgres — never point them at production:

```bash
TEST_DATABASE_URL=postgresql://postgres@localhost:5432/loop_test node scripts/run-migrations.js
TEST_DATABASE_URL=postgresql://postgres@localhost:5432/loop_test npm run test:db
```

Measured on the current tree: 40 migrations apply cleanly to a fresh database; DB suite 41/41; unit suite 515 passed / 41 skipped (the skips are the DB integration tests); e2e 7/7. The CI badge above is the live status — trust it over these numbers if they ever disagree.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Security reports: [SECURITY.md](./SECURITY.md).

---

<div align="center">

<img src="./public/creator.jpg" width="84" height="84" style="border-radius: 20px; object-fit: cover;" alt="Sanjay Kamal S" />

### Built by Sanjay Kamal S
*Creator of LOOP • VIT-AP University*

</div>
