# LOOP Architecture & System Specification

## 1. Overview
LOOP is a ride-coordination web application for VIT-AP University students (institutional-email accounts; gender and driver details are self-reported, not verified). Students discover, join, and coordinate shared auto/cab trips ("loops") between campus and regional transit hubs (Vijayawada, Guntur), chat with co-riders, see an exact fare-split estimate (display only, no payments), and compose SOS messages to a chosen emergency contact. Single campus only; multi-campus is not shipped. The root README is canonical — this file only records architecture decisions.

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

### 3.1 Three-Tier Student Email Gating
1. **Client-Side Validation**: Strict RFC regex requiring `@vitap.ac.in` or `@vitapstudent.ac.in` domains, rejecting plus-addressing (`+alias`) and sub-domain spoofing.
2. **Edge Route Validation**: `/api/auth/validate-email` validates format, checks dynamic admin whitelist table, and enforces IP/email sliding-window rate limiting.
3. **Database Level (PostgreSQL BEFORE INSERT Trigger)**: `check_auth_user_email_domain()` executes on `auth.users`, ensuring unapproved domains or plus-addressed emails cannot be registered even if API layer is bypassed.

### 3.2 Row Level Security (RLS) & InitPlan Performance
All 14 public schema tables enforce Row Level Security (37 policies). All policy clauses utilize `(SELECT auth.uid())` and `(SELECT auth.role())` to ensure PostgreSQL executes the auth check once via an **InitPlan** rather than re-evaluating per row.
- `loops`: Non-members see only live rides (open/started/active/in_progress, not expired); creator/members keep access to their own rides in any state. Female-only rides are visible/joinable only to users whose self-reported gender is female.
- `loop_members`: Rosters follow the same live-ride bound for non-members. Joins gated by loop status, capacity, and the female-only rule.
- `messages`: Insert permitted only to verified participants of active loops.
- `profile_contacts`: Dedicated private table separating personal phone numbers from public profiles. Accessible only by co-passengers of active loops via `get_loop_contacts()` RPC.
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
- **Capacity Enforcement**: Seat capacity (2 to 10 riders) is guarded by a PostgreSQL `BEFORE INSERT` trigger executing `SELECT ... FOR UPDATE` on `loops`. This locks the target row during membership join, preventing race-condition overfilling without app-level mutexes.
- **Account Deletion Safeguard**: `messages.user_id` utilizes `ON DELETE SET NULL`. When a user deletes their account, their past messages and departure notices remain intact with `user_id: null` so co-riders are not stranded or confused by ghost cancellations.

---

## 5. SOS Behaviour (honest scope)
- SOS **composes** a message (ride details + one-time GPS pin) to **one** selected emergency contact and opens WhatsApp/SMS/the dialer. The user must hit send; there is no automatic dispatch, no live/background location tracking.
- WhatsApp needs internet. SMS (`sms:`) and calls (`tel:`) are the offline paths; a cached ride manifest in `localStorage` lets the composer work with poor connectivity, but nothing is sent until the user sends it.
- Trusted drivers are a private, owner-only contact list. Loop does not verify drivers.
- Push notifications: users opt in per device; dispatch (`POST /api/push/send`) is service-role only.
