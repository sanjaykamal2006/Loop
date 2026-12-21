# Loop — Tomorrow Round Summary (2026-12-21)

Owner-authorized round ("Build and merge after CI"), implemented per
`TOMORROW_ROUND_DECISIONS.md` (12 decisions) + `REPORT_FRESH3.md`.
Local commit only in this worktree; parent ships (push/PR/merge/prod).
Production was **not** touched or re-verified by this builder.

## What changed

### Migrations (58 total, 29 public tables, RLS 29/29, 62 public policies)
- `20261133_profile_privacy_pii.sql` — `profiles_select` self-only; roster is
  the sole reg/gender/bio source (creator/members, departure−48h to expiry,
  never cancelled, own row full); display RPC name/avatar/tick only;
  block helpers moved to non-exposed `loop_private` schema, public
  block/profile oracles dropped; fare board block-filtered; display
  name/bio + ride category reject phone/email (existing rows scrubbed);
  green tick server-computed from college-email domain
  (`vitapstudent.ac.in` / `vitap.ac.in`), copy "College email verified";
  `get_my_blocked_people()` for the unblock list.
- `20261134_participation_trust.sql` — participation ledger;
  `trust_events` / `trust_warnings` / `user_notifications` (in-app +
  push outbox) / `user_sanctions`; reports only from co-riders present at
  departure, 30-day window, `submit_report`/`undo_report` RPCs (direct
  insert revoked), 5 distinct reporters = 3-point cluster = warning,
  reporters notified; host no-show (7 days, same pair once/180 days,
  unmark); late host cancel (<2h/after departure with members, trigger,
  earliest-departure + left-inside-window evasion guards); unified
  3 points = warning, points expire 180 days, consumed by warning,
  retract on undo/unmark/dismiss; owner ban = DB sanction freeze +
  Auth ban (admin route), whitelist sync never unbans sanctioned;
  trust state carried in the 62-day tombstone.
- `20261135_waitlist_chat.sql` — `ride_waitlist` (full-only, max 5 active
  waits/student, 20/ride, first eligible offered a seat held 15 minutes,
  reserved against direct joins, claim/leave/status RPCs, host queue
  count, own position, push/outbox); chat insert/edit until
  departure+24h, cancelled closes immediately, delete-own still allowed,
  history readable.

### App / UI
Tags removed (College/Workplace/Role, Institutional Email); reg-no
profile-page-only in UI; create lands in the ride (incl. return trip);
My Rides upcoming/past with waitlist badges; Home quick actions
(My Rides/Drivers/Expected Fares), next-ride card, emergency-contact
prompt; unblock list with names; warning/suspension/notification
banner; report undo + window states; host no-show marking; waitlist
card (join/position/claim/leave, host count); chat-closed states;
delete modal honestly states the shared-driver listing + phone survive
and trust state tombstones; sensitive profile embeds stripped from
client queries (chat, chat list, fares, vehicles, edit ride).

### Server
Actor-triggered pushes block-filtered (join/chat/cancel/ride-update/
reminders; fail-closed); notification outbox dispatch route + cleanup
drain, waitlist expiry sweep, trust purge; admin reports queue shows
warnings/sanctions, `ban_user`/`lift_ban` (DB + Auth); export includes
trust/waitlist/participation; whitelist sync sanction guard.

### Copy/docs
README, ARCHITECTURE, OPERATIONS, BUILD, .env.example, privacy/terms
pages + in-app privacy/terms modals updated to the new behaviour and
counts (58 migrations / 29 tables / 62 policies). No email warning
claim (in-app + best-effort push only).

## Gates (exact, local, timeboxed)
- Fresh DB from zero: **58/58 migrations applied**
- DB integration (`test:db`, scratch PostgreSQL): **67/67 passed**
  (62 existing updated + 5 new tomorrow-round bypass tests)
- Unit (`test:run`): **862 passed / 67 skipped** (skips = DB suite
  without `TEST_DATABASE_URL`)
- E2E (Playwright, production build, CI dummy Supabase env): **13/13**
- Typecheck: pass. Lint: **0 errors, 63 warnings**.
  `verify:deps`: pass. `check:secrets`: pass (365 tracked files).
  Production build: pass (dummy public env, as in CI).

Bugs found by the new bypass tests and fixed in-migration:
waitlist RPC `status` column ambiguity (`#variable_conflict use_column`),
report-cluster reporters not notified (warning issued before reports
marked counted), waitlist queue position ties (clock_timestamp default).

## Production handoff (parent/Sanjay)
1. Merge after CI (owner-authorized for this round).
2. Paste migrations one at a time in order from
   `~/workspace/loop-review/20261133_profile_privacy_pii.sql`,
   `20261134_participation_trust.sql`, `20261135_waitlist_chat.sql`,
   running the matching guarded insert from
   `~/workspace/loop-review/loop-ledger-tomorrow.sql` after each file.
   Expected final ledger count: **58** (was 55).
3. Verify production ledger + 29 tables/RLS before quoting 58 applied.

## Residuals / honest limits
- Report cluster = 3 points reconciles "5 reporters = warning" with the
  unified 3-point warning; excess points in a consumed event don't carry.
- Retracting a consumed point does not revoke an issued warning.
- Points live 180 days, tombstone cap 62 days: re-registering after
  tombstone expiry (or with a different email) evades points/sanction.
- Members who left past rides before this migration have no
  participation row and cannot report about those rides.
- Waitlist promotion is opportunistic (on touch + cleanup sweep), not
  guaranteed at the exact 15-minute expiry second; the reserved seat
  still cannot be taken meanwhile.
- Block secrecy: oracles removed and fare/push filtered, but inference
  from rides disappearing / join failure remains possible.
- Auth ban: an already-issued access token may work for reads until
  expiry (~1h); the DB freeze blocks participation writes immediately.
- Warning notifications are in-app + best-effort push; no email/Brevo.
- Pre-existing open items unchanged: `REMINDERS_CRON_SECRET` in Vercel
  unconfirmed; supabase_admin default privileges; Sanjay's Loop password
  change via secure card still outstanding (value never recorded).

## CI fix (PR #27, run 50846823394)

Test & Build failed in 2m20s; the error annotation anchors to step 10
(Run Unit & Component Tests; lint = step 8, verified via annotation
anchors), so coverage/migrations/DB/build/e2e never ran in CI. All CI
steps pass locally in order (verify:deps, secrets 377 files, lint
0 errors/63 warnings, typecheck, unit 862/67 skipped, coverage exit 0
at 72.18/61.91/72.13/73.90 vs thresholds 64/54/61/66, fresh-DB
migrations 58/58 + test:db 67/67 on local PostgreSQL 16, build and
e2e 13/13 with CI dummy env; fresh-checkout `npm ci` + unit also pass).
The unit suite contained reproduced order-dependent flakes, fixed
test-only: PastLoopsView per-test `supabase.from` mockImplementation
leaked past `clearAllMocks` (empty-state failure under shuffle seeds
3/7), validate-email tests relied on another test setting
`SUPABASE_SERVICE_ROLE_KEY` (503 instead of 403 when run first), and
logger telemetry-handler registration starved the diagnostic buffer
under shuffle. After the fix the affected files pass normal order and
shuffle seeds 2/3/7/8. PG17-only DB behaviour remains untested locally
(local scratch is PG16); CI rerun is the PG17 check.
