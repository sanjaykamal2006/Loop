# LOOP Architecture & System Specification

## 1. Overview
LOOP is a ride-coordination web application for VIT-AP institutional-email account holders — students and faculty — plus approved whitelist addresses (gender, registration numbers, age, and driver details are self-reported, not verified). Members discover, join, and coordinate shared auto/cab trips ("loops") between campus and regional transit hubs (Vijayawada, Guntur), chat with co-riders, see an exact fare-split estimate (display only, no payments), and compose SOS messages (including the ride host's name and registration number) to a chosen emergency contact. Emergency contacts and trusted drivers are owner-only. Single campus only; multi-campus is not shipped. The root README is canonical — this file only records architecture decisions.

---

## 2. Technical Stack
- **Framework**: Next.js 16 (App Router, Turbopack)
- **Runtime**: React 19, TypeScript 5
- **Styling**: Tailwind CSS 4, Lucide React
- **Backend & Realtime**: Supabase (PostgreSQL 17, Auth, Realtime, Storage)
- **Rate Limiting**: Shared PostgreSQL Rate Limiter (`rate_limits` table + `check_rate_limit()` RPC) with memory fallback
- **Hosting & Edge**: Vercel
- **Testing**: Vitest, React Testing Library, JSDOM, Playwright + axe (e2e)

---

## 3. Security & Access Control Model

### 3.1 Three-Tier Institutional Email Gating
1. **Client-Side Validation**: Strict RFC regex requiring `@vitap.ac.in` or `@vitapstudent.ac.in` domains, rejecting plus-addressing (`+alias`) and sub-domain spoofing.
2. **Edge Route Validation**: `/api/auth/validate-email` validates format, checks dynamic admin whitelist table, and enforces IP/email sliding-window rate limiting.
3. **Database Level (PostgreSQL BEFORE INSERT Trigger)**: `check_auth_user_email_domain()` executes on `auth.users`, ensuring unapproved domains or plus-addressed emails cannot be registered even if API layer is bypassed.

### 3.2 Row Level Security (RLS) & InitPlan Performance
All 16 public schema tables enforce Row Level Security (39 policies; `account_tombstones` has RLS on with no policies, so client roles get nothing). Many policy clauses wrap the auth check as `(SELECT auth.uid())` so PostgreSQL can evaluate it once via an **InitPlan** rather than per row, but this is not universal — some policies call `auth.uid()` directly; do not assume the InitPlan form when adding or auditing policies.
- `loops`: Non-members see only live rides (open/started/active/in_progress, not expired); creator/members keep access to their own rides in any state. Female-only rides are visible/joinable only to users whose self-reported gender is female.
- `loop_members`: Roster rows are readable only by the row's owner, the ride's creator, or its members. The pre-join roster display (name/avatar/verified badge of host and members, live rides only) comes from the `get_loop_roster()` SECURITY DEFINER RPC, which returns reg_no/gender/bio only to the creator/members. Joins gated by loop status, capacity, and the female-only rule.
- `messages`: Insert permitted only to participants of active loops. Message reactions are stored on the message row; chat messages are also cached in the device's localStorage.
- Visibility (one rule everywhere): before joining a live ride, signed-in users see only display fields — the host's and members' name, avatar, and verified badge (female-only rides only to users whose self-reported gender is female) — not registration number, gender, or bio. Full profile fields are visible only to yourself and co-members, and co-member visibility ends 7 days after the ride ends or its status last changes; on the expected-fares board only name and avatar are shown; phone numbers are visible to co-members only from 48 hours before departure through the ride window. Avatars are in a private bucket, served via 1-hour signed URLs minted only for users who can already see the owner in a ride context or on the fare board.
- `profile_contacts`: Dedicated table separating a member's own phone number from public profiles (the legacy `profiles.phone_number` is forced NULL). Access via the `get_loop_contacts()` RPC follows the 48-hour rule above: co-members only, from 48 hours before departure through the ride window. Phone numbers also exist in emergency-contact/trusted-driver entries (owner-only) and on-device caches.
- `loop_bans`: host removal of a member records a ban for that ride; the banned user cannot rejoin that ride, can see their own ban record, and the host can lift the ban (unban). Cancelled/ended rides cannot be reopened.
- Ride-wants board: a want's destination, date, time, and note are visible to signed-in users (name not shown); the board shows the top 20 wants and always shows the viewer's own posts. Expired ride-wants are purged; expected-fare posts are purged after 30 days.
- `chat_read_state`: Server-side read marks (20261025). Owner-only RLS + authenticated-only `get_unread_loop_ids()` SECURITY INVOKER RPC signs the unread-badge contract: participant loops that are still chat-list-reachable (open/started/active/in_progress, departure ≤ 2h old, not expired) with ≥1 message from someone else (or a NULL-user system notice) newer than `last_read_at`. Callable resolution goes through `auth.uid()` (20261028) — Supabase keeps it current across PostgREST GUC contracts, and the 20260901 pipeline stub supplies the same name for embedded PG17.

### 3.3 HTTP Defense-in-Depth Headers
Configured in `next.config.ts`:
- `Content-Security-Policy`: generated per request in `src/proxy.ts` with a nonce + JSON-LD hash (do not add a static CSP to `next.config.ts`).
- `X-Frame-Options`: `DENY`
- `X-Content-Type-Options`: `nosniff`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Strict-Transport-Security`: `max-age=31536000; includeSubDomains; preload`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=(self)`

---

## 4. Concurrency & Data Integrity
- **Capacity Enforcement**: Capacity (`participants_limit`, 1 to 10, host counted in that limit) is guarded by a PostgreSQL `BEFORE INSERT` trigger executing `SELECT ... FOR UPDATE` on `loops`. This locks the target row during membership join, preventing race-condition overfilling without app-level mutexes.
- **Account Deletion Safeguard**: `messages.user_id` utilizes `ON DELETE SET NULL`, and deletion scrubs the user's message bodies to an anonymised placeholder. A hosted ride with passengers is cancelled and detached (`creator_id` nulled) rather than hard-deleted, so its route/time/fare and the scrubbed placeholders remain visible to members until the purge 7 days after the scheduled departure (a cancelled ride is kept until departure + 7 days); backups and logs are not erased. Avatar objects are deleted via the Storage API on replace and on account deletion; the avatar bucket is private (1-hour signed URLs scoped to users who can already see the owner in a ride context or on the fare board; anyone handed a signed URL can fetch the image until it expires), and cached copies on other devices may persist after deletion. If a daily cap or ride ban is still active at deletion, a tombstone (SHA-256 hash of the email — no email stored — plus active cap counts and banned live-ride IDs, kept at most 62 days) carries it across deletion so re-registering with the same email restores it; nothing is stored when no cap/ban is active. Account deletion clears Loop's localStorage caches on that device; service-worker Cache Storage (avatars/images/app shell) is not cleared on sign-out or deletion.

---

## 5. SOS Behaviour (honest scope)
- SOS **composes** a message (ride details + one-time GPS pin) to **one** selected emergency contact and opens WhatsApp/SMS/the dialer. The user must hit send; there is no automatic dispatch, no live/background location tracking.
- WhatsApp needs internet. SMS (`sms:`) and calls (`tel:`) are the offline paths; a cached ride manifest in `localStorage` lets the composer work with poor connectivity, but nothing is sent until the user sends it.
- Trusted drivers are a private, owner-only contact list. Loop does not verify drivers.
- Push notifications: users opt in per device; exactly two fixed-template events are wired, both best-effort (no chat-message push, no app badges, delivery not guaranteed): an alert to the **host when someone joins their ride**, triggered by the joining member via `POST /api/push/notify-join` and addressed to the host only — the template includes the joiner's display name and the ride destination, which travel in the push payload — and an alert to **joined members when the host cancels**, triggered via `POST /api/push/notify-cancel`, whose template includes the destination only, no host name. While the app is open, chat messages instead raise a generic local alert (no message text, no sender name) plus an in-app unread dot. `POST /api/push/send` is a separate service-role-only dispatch route, not used by either alert.
- Retention mechanism: rides/messages purge 7 days after scheduled departure, expired ride-wants purge after expiry, expected-fare posts purge after 30 days — all via scheduled jobs (pg_cron and/or the daily GitHub Action). That is a mechanism, not a guarantee; if the jobs stop, data remains longer.
