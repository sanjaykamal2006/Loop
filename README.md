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

- **Rides ("loops"):** create/join/leave/edit shared rides with capacity, departure time, vehicle type, and an optional female-only flag. The home feed paginates (30 per page, "Load more"); joined rides are fetched separately so chats don't disappear when a ride leaves the feed window. A host removing a member bans them from that ride — they cannot rejoin it unless the host lifts the ban (unban). Cancelled or ended rides cannot be reopened. When a host cancels, joined members are notified only by a best-effort push (only if they enabled push; delivery is not guaranteed) — cancelling does not guarantee every member sees it. If the host moves departure earlier, every member's phone-sharing consent for that ride is reset and each member must opt in again before any number is revealed. Ride invite links open that exact ride after login; only signed-in students (institutional-email or approved whitelist accounts) can open them, so forwarding a link to someone without an eligible account does not give them access — they will be asked to sign in first.
- **Realtime chat** per ride (Supabase Realtime), with read state synced server-side and a reactions field stored on the message (no reaction UI is currently wired up, so users cannot add reactions in the app). Deleting a message removes it from the chat for everyone, including members who had already loaded it and from the on-device cache — but anyone who already saw, copied, or screenshotted it keeps that copy. If you enable push notifications, a new chat message can also trigger a generic chat ping to the ride's other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes. While the app is open, a new chat message additionally raises a generic local alert (no message text, no sender name) plus an in-app unread dot.
- **Fare split estimate:** exact whole-rupee allocation (e.g. ₹100 ÷ 3 = ₹34 + ₹33 + ₹33). It is display math only — Loop does not collect, track, or settle payments. On the expected-fares board, only your name and avatar are shown with your fare post; fare posts are purged after 30 days.
- **Emergency contacts + SOS composer:** SOS **composes** a message (ride details, including the ride host's name and registration number, + a one-time GPS pin) to **one** selected contact and opens WhatsApp/SMS/the dialer — **you still have to hit send**. There is no live location tracking, no background tracking, and no automatic dispatch. WhatsApp needs internet; SMS and calls work without data.
- **Emergency contacts + your private trusted-driver list:** private, owner-only lists you save yourself — other users cannot see them. Separately, Loop has a shared driver directory listing driver name, vehicle and phone number (the number is visible to signed-in students so they can call the driver), self-reported by Loop users and not verified by Loop; any signed-in student can give a listed driver one thumbs-up or thumbs-down, and the aggregate rating counts and percentage are withheld server-side (returned as NULL) until at least 5 votes. The directory is visible to signed-in students. Reports about a listing are insert-and-read-your-own only — other students cannot see your report. There is no report-review queue and no promise that a report will be reviewed or acted on; hiding a listing is a manual moderation action done with service-role access, not by users, and a reported listing stays up unless moderation hides it. If you submit a listing, you can delete your own listing only while it has no reports and is not hidden (its votes are deleted with it); once it has been reported or hidden you cannot delete it, so deleting cannot erase reports or reset moderation. You cannot edit a listing or delete anyone else's; a listing whose submitter account is gone can only be removed by moderation. Loop does **not** verify drivers or contacts; a directory listing or rating is other students' self-reported opinion, not a safety guarantee.
- **Female-only rides** rely on self-reported gender (Loop does not verify it) plus database guards (non-female users can't see/join them; a host can't flip a ride to female-only after others have joined; gender is editable in your profile except it is locked while you are in an active female-only ride).
- **Push notifications:** users can enable Web Push in their profile to get best-effort alerts for exactly three events, all fixed templates: **(1) someone joins a ride you host** — the host join alert includes the joiner's display name and the ride destination, so those two fields travel in the push payload to the host's device; **(2) the host cancels a ride you joined** — the member cancel alert includes the destination only, no host name; **(3) a new chat message in a ride you are in** — a generic chat ping to the ride's other members when a new chat message arrives — destination only, no sender name and no message text, capped at one ping per ride per recipient per 10 minutes. Those are the only pushes Loop sends (no app badges; delivery is not guaranteed — in particular a host cancellation does not guarantee joined members are notified). Tapping a push opens the ride it is about, whether the app was closed or already open in the background. Joining triggers the first via `POST /api/push/notify-join` (host only); cancelling triggers the second via `POST /api/push/notify-cancel` (joined members only); sending a chat message triggers the third via `POST /api/push/notify-chat` (the ride's other members only). Ordinary users can trigger those templated alerts by joining, cancelling, or sending a chat message, but cannot compose the wording or address pushes to anyone else. `POST /api/push/send` is a separate service-role-only dispatch route and is not used by these alerts. Requires VAPID env vars (see `.env.example`).
- **Single campus:** VIT-AP only. Multi-campus is not a shipped feature and there is no campus registry in the code.

## How it works

- **Stack:** Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS 4, Supabase (Postgres + Auth + Realtime + Storage), deployed on Vercel.
- **Auth:** institutional email domains only (`@vitapstudent.ac.in`, `@vitap.ac.in`), enforced client-side, at `/api/auth/validate-email`, and by a Postgres trigger on `auth.users`. Plus-addressing is rejected. A small external whitelist (`allowed_external_emails`, synced from the `EXTERNAL_EMAIL_WHITELIST` env var — removing an address from the env revokes its synced row) covers approved non-institutional addresses.
- **Database:** 18 public tables, RLS enabled on all 18 (18/18), 48 public policies, and 50 migrations. Non-members can only see **live** rides; roster rows themselves are readable only by the ride's creator, its members, or the row's owner, and creators/members keep access to their own rides in any state. Visibility: before joining a live ride, signed-in users see only display fields — the host's and members' name, avatar, and institutional-email badge (account domain only — not identity or student-status verification) (female-only rides only to users whose self-reported gender is female) — not their registration number, gender, or bio. Full profile fields are visible only to yourself and your co-members, and co-member visibility ends 7 days after the ride ends or its status last changes; on the expected-fares board only name and avatar are shown; phone sharing is off by default and opt-in per ride: a member's number is shown only to co-members of that same ride who have also opted to share their own number, and only from 2 hours before departure through the ride window. If the host moves departure earlier, all phone-sharing consent for that ride is reset — nobody's number is revealed under the new, earlier time until they opt in again. You can turn sharing off again for a ride and your number is hidden again, but anyone who saw or copied it while it was shared keeps that copy — turning it off cannot take it back. Avatars live in a private storage bucket and are served via signed URLs (1-hour expiry) minted only for users who can already see you in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires, and cached copies on devices may persist after you replace or delete your avatar. A member's own phone number lives in `profile_contacts` behind that mutual-consent, 2-hour gating (the per-ride sharing choice is stored as a consent flag) and the legacy `profiles.phone_number` column is forced NULL — but phone numbers also exist as emergency-contact and private trusted-driver entries other people save, as shared-directory driver numbers visible to signed-in students, and in on-device localStorage caches. Ride bans are stored in `loop_bans`; a banned user can see their own ban record.
- **Rate limiting:** Postgres-backed (`rate_limits` table + service-role-only `check_rate_limit()` RPC), with an in-memory fallback if the DB is unreachable. No Upstash/Redis.
- **Cleanup:** rides expire to `ended` after their window. Rides and their messages are purged 7 days after the scheduled departure time — a cancelled ride is likewise kept until departure + 7 days, not purged 7 days after cancellation. Expected-fare posts are purged after 30 days. The mechanism is scheduled jobs, not a guarantee: pg_cron in the database (expiry every 15 minutes, purge daily) and/or the `Daily Ride Cleanup` GitHub Action fallback, which calls `POST /api/cleanup` once a day. If those jobs stop running, data can remain longer than the periods above.
- **Security headers:** per-request CSP nonce from `src/proxy.ts`; static HSTS/frame/content-type headers in `next.config.ts`. Admin/cron routes fail closed and compare bearer secrets in constant time.

### API routes (`Loop-App-2-codebase/src/app/api/`)

| Route | Purpose |
| :--- | :--- |
| `GET /api/keep-alive` | Health check with DB round-trip; 503 when the DB is unreachable |
| `POST /api/auth/validate-email` | Pre-signup email/domain validation |
| `GET /api/account/export` | Authenticated download-my-data export: JSON of your own rows only (account, profile, phone, emergency contacts, rides you hosted, memberships of rides you joined, messages you sent, trusted-driver entries and shared drivers you added, fare entries, shared-driver votes/reports you made, chat read state, push-subscription metadata). Excluded: other people's data, reactions, push endpoint/keys, avatar image files, and ride details of rides you joined but did not host |
| `POST /api/account/delete` | Authenticated account deletion: cancels/detaches rides, scrubs messages, deletes avatar objects via the Storage API, deletes profile + auth user. If a daily cap or ride ban is still active, or you have shared-driver votes, a hashed-email tombstone (SHA-256 of the email, no email stored; kept at most 62 days) carries the cap/ban and your shared-driver votes across deletion so re-registering with the same email restores them — deleting and re-registering does not let you vote on the same driver again; nothing is stored when no cap/ban is active and you have no driver votes. Deletion also deletes reports you filed and your per-ride phone-sharing consent flags; a directory entry you submitted survives with `added_by` set to NULL (driver name/vehicle/phone number remain listed), and chat-push rate-limit keys expire by their window rather than being erased by deletion |
| `GET /api/admin/stats` | Bearer-secret admin metrics |
| `POST /api/admin/sync-whitelist` | Whitelist sync (upsert + revocation); bearer must be `CRON_SECRET` only — no service-role fallback, 503 if unset |
| `POST /api/cleanup` | Ride expiry + purge (called daily by the cleanup GitHub Action); bearer must be `CLEANUP_CRON_SECRET` only — no service-role fallback, 503 if unset |
| `POST /api/push/notify-join` | Authenticated join trigger: sends the fixed-template (joiner display name + destination), best-effort join alert to the ride host only |
| `POST /api/push/notify-cancel` | Authenticated host-cancel trigger: sends the fixed-template (destination only, no host name), best-effort cancel alert to the ride's joined members only |
| `POST /api/push/notify-chat` | Authenticated chat-message trigger: sends the fixed-template generic chat ping (destination only, no sender name, no message text), best-effort and capped at one ping per ride per recipient per 10 minutes, to the ride's other members only |
| `POST /api/push/send` | **Service-role only** push dispatch (not used by the join, cancel, or chat alerts) |
| `POST /api/telemetry` | Capped first-party client-error ingest (server logs only) |

## Accessibility

Ride cards are keyboard-operable (focusable, Enter/Space, visible focus ring), and primary touch targets (modal close, header, clear-search, remove-member, load-more) are at least 44px. Axe checks run in e2e scoped to the `wcag2a` and `wcag2aa` rule tags only (`color-contrast` is included within that scope; best-practice and other-tagged rules are not run, so this is not a full axe run): login and signup in the dark theme (pre-auth there is no profile, so light/paper are unreachable there), and signed-in home, create, chat list, chat room, SOS modal, profile, and ride details in **all three themes** (dark/light/paper). That is the scope of the automated check — **Loop does not claim full WCAG compliance**, and screens outside that list are not covered by the axe check.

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

Schema counts above (50 migrations, 18 public tables, RLS on 18/18, 48 public policies) are the current schema. Last measured test run before this round (UX round, 2026-12-21, local scratch PostgreSQL 16; CI runs PostgreSQL 17): unit suite 804 passed / 48 skipped (skips are DB integration tests without a database URL) with coverage thresholds passing (74.22% statements, 63.87% branches, 72.05% functions, 75.93% lines); e2e 13/13 including tag-scoped axe (`wcag2a`/`wcag2aa`) across dark/light/paper themes; typecheck, lint (0 errors, 53 warnings), secret scan (332 files) and production build passed. Those test numbers predate the current schema and will be replaced by the next measured run. The CI badge above is the live status — trust it over these numbers if they ever disagree.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Security reports: [SECURITY.md](./SECURITY.md).

---

<div align="center">

<img src="./public/creator.jpg" width="84" height="84" style="border-radius: 20px; object-fit: cover;" alt="Sanjay Kamal S" />

### Built by Sanjay Kamal S
*Creator of LOOP • VIT-AP University*

</div>
