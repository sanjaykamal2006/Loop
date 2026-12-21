<div align="center">

<img src="./public/logo.png" width="80" alt="LOOP Logo" style="border-radius: 20px;" />

# LOOP — Campus Ride Coordination for VIT-AP

[![CI](https://github.com/sanjaykamal2006/Loop/actions/workflows/ci.yml/badge.svg)](https://github.com/sanjaykamal2006/Loop/actions/workflows/ci.yml)
[![Live Web App](https://img.shields.io/badge/Production-loop--app.runs--on.dev-FFC554?style=for-the-badge&logoColor=black)](https://loop-app.runs-on.dev)

A mobile-first web app for people with **VIT-AP institutional email accounts** (students and faculty) plus a small number of approved whitelist addresses to coordinate shared autos/cabs: post a ride, join one, chat with co-riders, and split the fare estimate — instead of burying requests in WhatsApp groups.

</div>

> **This README is the single source of truth.** The app code lives in [`Loop-App-2-codebase/`](./Loop-App-2-codebase/); its README is just a pointer back here. Operations detail is in [`Loop-App-2-codebase/docs/OPERATIONS.md`](./Loop-App-2-codebase/docs/OPERATIONS.md), architecture notes in [`Loop-App-2-codebase/ARCHITECTURE.md`](./Loop-App-2-codebase/ARCHITECTURE.md), and the Android TWA build in [`Loop-App-2-codebase/BUILD.md`](./Loop-App-2-codebase/BUILD.md). Environment variables are documented in [`Loop-App-2-codebase/.env.example`](./Loop-App-2-codebase/.env.example) — that file, not this README, is the canonical env list.

---

## What it does

- **Rides ("loops"):** create/join/leave/edit shared rides with capacity, departure time, vehicle type, and an optional female-only flag. The home feed paginates (30 per page, "Load more"); joined rides are fetched separately so chats don't disappear when a ride leaves the feed window. A host removing a member bans them from that ride — they cannot rejoin it unless the host lifts the ban (unban). Cancelled or ended rides cannot be reopened.
- **Realtime chat** per ride (Supabase Realtime), with read state synced server-side and message reactions stored on the message. There is no chat-message push; while the app is open, a new chat message raises a generic local alert (no message text, no sender name) plus an in-app unread dot.
- **Ride-wants board:** signal demand for a destination. The board shows aggregate counts to signed-in users — **including solo requests**: a solo want's destination, date, time, and note are visible to every signed-in user ("1 student wants this — be the 2nd!"). The board shows the top 20 wants, and your own posts are always shown to you. Your name/identity is not shown on the board, but the trip details and note are, so do not post a want you need kept private.
- **Fare split estimate:** exact whole-rupee allocation (e.g. ₹100 ÷ 3 = ₹34 + ₹33 + ₹33). It is display math only — Loop does not collect, track, or settle payments. On the expected-fares board, only your name and avatar are shown with your fare post; fare posts are purged after 30 days.
- **Emergency contacts + SOS composer:** SOS **composes** a message (ride details, including the ride host's name and registration number, + a one-time GPS pin) to **one** selected contact and opens WhatsApp/SMS/the dialer — **you still have to hit send**. There is no live location tracking, no background tracking, and no automatic dispatch. WhatsApp needs internet; SMS and calls work without data.
- **Emergency contacts + trusted drivers:** private, owner-only lists you save yourself — other users cannot see them. Loop does **not** verify drivers or contacts.
- **Female-only rides** rely on self-reported gender (Loop does not verify it) plus database guards (non-female users can't see/join them; a host can't flip a ride to female-only after others have joined).
- **Push notifications:** users can enable Web Push in their profile to get best-effort alerts for exactly two events, both fixed templates: **(1) someone joins a ride you host** — the host join alert includes the joiner's display name and the ride destination, so those two fields travel in the push payload to the host's device; **(2) the host cancels a ride you joined** — the member cancel alert includes the destination only, no host name. Those are the only pushes Loop sends (no chat-message push, no app badges; delivery is not guaranteed; chat messages only raise the generic local alert and unread dot described above, while the app is open). Joining triggers the first via `POST /api/push/notify-join` (host only); cancelling triggers the second via `POST /api/push/notify-cancel` (joined members only). Ordinary users can trigger those templated alerts by joining or cancelling, but cannot compose the wording or address pushes to anyone else. `POST /api/push/send` is a separate service-role-only dispatch route and is not used by either alert. Requires VAPID env vars (see `.env.example`).
- **Single campus:** VIT-AP only. Multi-campus is not a shipped feature and there is no campus registry in the code.

## How it works

- **Stack:** Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS 4, Supabase (Postgres + Auth + Realtime + Storage), deployed on Vercel.
- **Auth:** institutional email domains only (`@vitapstudent.ac.in`, `@vitap.ac.in`), enforced client-side, at `/api/auth/validate-email`, and by a Postgres trigger on `auth.users`. Plus-addressing is rejected. A small external whitelist (`allowed_external_emails`, synced from the `EXTERNAL_EMAIL_WHITELIST` env var — removing an address from the env revokes its synced row) covers approved non-institutional addresses.
- **Database:** 16 public tables, RLS enabled on all 16, 39 RLS policies, 45 migrations in `Loop-App-2-codebase/supabase/migrations/`. Non-members can only see **live** rides; roster rows themselves are readable only by the ride's creator, its members, or the row's owner, and creators/members keep access to their own rides in any state. Visibility: before joining a live ride, signed-in users see only display fields — the host's and members' name, avatar, and verified badge (female-only rides only to users whose self-reported gender is female) — not their registration number, gender, or bio. Full profile fields are visible only to yourself and your co-members, and co-member visibility ends 7 days after the ride ends or its status last changes; on the expected-fares board only name and avatar are shown; phone numbers are visible to co-members only from 48 hours before departure through the ride window. Avatars live in a private storage bucket and are served via signed URLs (1-hour expiry) minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires, and cached copies on devices may persist after you replace or delete your avatar. A member's own phone number lives in `profile_contacts` behind that 48-hour gating and the legacy `profiles.phone_number` column is forced NULL — but phone numbers also exist as emergency-contact and trusted-driver entries other people save, and in on-device localStorage caches. Ride bans are stored in `loop_bans`; a banned user can see their own ban record.
- **Rate limiting:** Postgres-backed (`rate_limits` table + service-role-only `check_rate_limit()` RPC), with an in-memory fallback if the DB is unreachable. No Upstash/Redis.
- **Cleanup:** rides expire to `ended` after their window. Rides and their messages are purged 7 days after the scheduled departure time — a cancelled ride is likewise kept until departure + 7 days, not purged 7 days after cancellation. Expired ride-wants are purged after they expire, and expected-fare posts are purged after 30 days. The mechanism is scheduled jobs, not a guarantee: pg_cron in the database (expiry every 15 minutes, purge daily) and/or the `Daily Ride Cleanup` GitHub Action fallback, which calls `POST /api/cleanup` once a day. If those jobs stop running, data can remain longer than the periods above.
- **Security headers:** per-request CSP nonce from `src/proxy.ts`; static HSTS/frame/content-type headers in `next.config.ts`. Admin/cron routes fail closed and compare bearer secrets in constant time.

### API routes (`Loop-App-2-codebase/src/app/api/`)

| Route | Purpose |
| :--- | :--- |
| `GET /api/keep-alive` | Health check with DB round-trip; 503 when the DB is unreachable |
| `POST /api/auth/validate-email` | Pre-signup email/domain validation |
| `POST /api/account/delete` | Authenticated account deletion: cancels/detaches rides, scrubs messages, deletes avatar objects via the Storage API, deletes profile + auth user. If a daily cap or ride ban is still active, a hashed-email tombstone (SHA-256 of the email, no email stored; kept at most 62 days) carries it across deletion so re-registering with the same email restores it; nothing is stored when no cap/ban is active |
| `GET /api/admin/stats` | Bearer-secret admin metrics |
| `POST /api/admin/sync-whitelist` | Whitelist sync (upsert + revocation); bearer must be `CRON_SECRET` only — no service-role fallback, 503 if unset |
| `POST /api/cleanup` | Ride expiry + purge (called daily by the cleanup GitHub Action); bearer must be `CLEANUP_CRON_SECRET` only — no service-role fallback, 503 if unset |
| `POST /api/push/notify-join` | Authenticated join trigger: sends the fixed-template (joiner display name + destination), best-effort join alert to the ride host only |
| `POST /api/push/notify-cancel` | Authenticated host-cancel trigger: sends the fixed-template (destination only, no host name), best-effort cancel alert to the ride's joined members only |
| `POST /api/push/notify-cancel` | Authenticated host-cancel trigger: sends the fixed-template (destination only, no host name), best-effort cancel alert to the ride's joined members only |
| `POST /api/push/send` | **Service-role only** push dispatch (not used by the join or cancel alerts) |
| `POST /api/telemetry` | Capped first-party client-error ingest (server logs only) |

## Accessibility

Ride cards are keyboard-operable (focusable, Enter/Space, visible focus ring), and primary touch targets (modal close, header, clear-search, remove-member, load-more) are at least 44px. Axe checks run in e2e on the login, signup, and signed-in home screens, with the axe `color-contrast` rule **enabled** on those screens — in the **dark theme only**; the light/paper themes are not axe-audited. That is the scope of the automated check — **Loop does not claim full WCAG compliance**, and screens outside login/signup/home are not covered by the axe contrast check.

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

Last measured run (round 4, fix/round4-leftovers, 2026-12-21, local scratch PostgreSQL 16; CI runs PostgreSQL 17): 45 migrations applied cleanly to a fresh database (16 public tables, RLS on 16/16, 39 public policies); DB integration suite 46/46; unit suite 661 passed / 46 skipped (skips are DB integration tests without a database URL); e2e 10/10 with axe color-contrast enabled across dark/light/paper themes; typecheck, lint (0 errors, 48 warnings), secret scan, coverage thresholds and production build pass. The CI badge above is the live status — trust it over these numbers if they ever disagree.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Security reports: [SECURITY.md](./SECURITY.md).

---

<div align="center">

<img src="./public/creator.jpg" width="84" height="84" style="border-radius: 20px; object-fit: cover;" alt="Sanjay Kamal S" />

### Built by Sanjay Kamal S
*Creator of LOOP • VIT-AP University*

</div>
