import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { createHash } from "node:crypto";

/**
 * Live-database tests for 20261120 round-4 residuals 2, 4, 5, 6:
 *
 *   2. Hashed-email tombstone: delete+recreate with the same email
 *      restores active daily-cap consumption and live-ride bans (the
 *      multi-step evasion), a brand-new email is untouched, a deletion
 *      with nothing active leaves no tombstone, an expired tombstone
 *      restores nothing, and authenticated clients cannot read the table.
 *   4. Fare-board in-place edits consume the daily quota like inserts;
 *      no-op updates stay free and a legitimate edit under the cap
 *      still works. (Ride-wants sections removed with the feature in
 *      20261126.)
 *   6. mark_chat_read stamps the server clock for members only, is
 *      monotonic, clears the unread badge, and direct client writes to
 *      chat_read_state are denied.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Round-4 tombstone/board/unread (20261120)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2010000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  beforeAll(() => {
    const isLocal = /localhost|127\.0\.0\.1/.test(TEST_DATABASE_URL as string);
    sql = postgres(TEST_DATABASE_URL as string, {
      max: 1,
      prepare: false,
      ssl: isLocal ? false : "require",
      connect_timeout: 20,
    });
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
  });

  it("tombstone restore, edit quota, creator guard and server mark-read", async () => {
    await sql
      .begin(async (tx) => {
        const expectReject = async (
          probe: (sp: postgres.TransactionSql) => Promise<unknown>,
          pattern: RegExp
        ) => {
          let message = "";
          await tx
            .savepoint(async (sp) => {
              try {
                await probe(sp);
              } catch (err) {
                message = (err as Error).message;
                throw err;
              }
            })
            .catch(() => {});
          expect(message).toMatch(pattern);
        };

        const makeUser = async (n: number, email?: string) => {
          const id = uid(n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${email ?? "r4_user" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R4 User " + n}, 'male')
          `;
          return id;
        };

        const makeLoop = async (creator: string, destination = "Station") => {
          const [row] = await tx<{ id: string }[]>`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, ${destination}, 10, 'open',
                    now() + interval '2 hours', now() + interval '7 hours')
            RETURNING id
          `;
          return row.id;
        };

        const impersonate = async (id: string) => {
          await tx`SELECT set_config('request.jwt.claim.sub', ${id}, true)`;
          await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${id}::text, 'role', 'authenticated')::text, true)`;
          await tx`SET LOCAL ROLE authenticated`;
        };
        const clearAuth = async () => {
          await tx`RESET ROLE`;
          await tx`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'service_role')::text, true)`;
        };

        // --- 2a: delete+recreate restores caps and bans ------------------
        const host = await makeUser(1);
        const banLoop = await makeLoop(host, "Ban Tombstone Ride");
        const evaderEmail = "r4_evader@vitapstudent.ac.in";
        const evader = await makeUser(2, evaderEmail);
        // Exhausted create cap, nearly-exhausted join cap, banned from a
        // live ride — exactly the state deletion used to wipe.
        await tx`
          INSERT INTO public.rate_limits (key, count, reset_at) VALUES
            (${"dbcap:create:" + evader}, 6, now() + interval '12 hours'),
            (${"dbcap:join:" + evader}, 8, now() + interval '12 hours')
        `;
        await tx`
          INSERT INTO public.loop_bans (loop_id, user_id, banned_by)
          VALUES (${banLoop}, ${evader}, ${host})
        `;

        // App deletion order: profile first (cascades the ban), auth last.
        await tx`DELETE FROM public.profiles WHERE id = ${evader}`;
        await tx`DELETE FROM auth.users WHERE id = ${evader}`;

        const expectedHash = createHash("sha256")
          .update(evaderEmail)
          .digest("hex");
        const tombstones = await tx<
          { email_hash: string; expires_at: Date }[]
        >`
          SELECT email_hash, expires_at FROM public.account_tombstones
          WHERE email_hash = ${expectedHash}
        `;
        expect(tombstones).toHaveLength(1);
        // Bounded retention: caps reset in 12h, so expiry is near, and
        // never beyond the 62-day hard cap.
        expect(new Date(tombstones[0].expires_at).getTime()).toBeLessThan(
          Date.now() + 62 * 24 * 60 * 60 * 1000
        );

        // Recreate with the same email under a new uuid.
        const evader2 = await makeUser(3, evaderEmail);

        // Tombstone consumed exactly once.
        const afterRestore = await tx`
          SELECT email_hash FROM public.account_tombstones
          WHERE email_hash = ${expectedHash}
        `;
        expect(afterRestore).toHaveLength(0);

        // Caps restored under the new id.
        const restoredCaps = await tx<{ key: string; count: number }[]>`
          SELECT key, count FROM public.rate_limits
          WHERE key IN (${"dbcap:create:" + evader2}, ${"dbcap:join:" + evader2})
          ORDER BY key
        `;
        expect(restoredCaps.map((r) => [r.key.split(":")[1], r.count])).toEqual([
          ["create", 6],
          ["join", 8],
        ]);

        // Ban restored: rejoining the ride is rejected...
        const restoredBan = await tx`
          SELECT loop_id FROM public.loop_bans
          WHERE loop_id = ${banLoop} AND user_id = ${evader2}
        `;
        expect(restoredBan).toHaveLength(1);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${banLoop}, ${evader2})
          `,
          /removed from this ride/i
        );
        // ...and hosting is still capped (no fresh harvesting budget).
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${evader2}, 'Harvest Again', 10, 'open',
                    now() + interval '1 hour', now() + interval '6 hours')
          `,
          /too many rides created in the last 24 hours/i
        );

        // --- 2b: brand-new email is untouched ----------------------------
        const fresh = await makeUser(4);
        const freshCaps = await tx`
          SELECT key FROM public.rate_limits
          WHERE key LIKE ${"dbcap:%:" + fresh}
        `;
        expect(freshCaps).toHaveLength(0);
        const freshLoop = await makeLoop(fresh, "Fresh User Ride");
        expect(freshLoop).toBeTruthy();

        // --- 2c: deletion with nothing active leaves no tombstone --------
        const quietEmail = "r4_quiet@vitapstudent.ac.in";
        const quiet = await makeUser(5, quietEmail);
        await tx`DELETE FROM public.profiles WHERE id = ${quiet}`;
        await tx`DELETE FROM auth.users WHERE id = ${quiet}`;
        const quietHash = createHash("sha256").update(quietEmail).digest("hex");
        const quietTombstone = await tx`
          SELECT email_hash FROM public.account_tombstones
          WHERE email_hash = ${quietHash}
        `;
        expect(quietTombstone).toHaveLength(0);

        // --- 2d: expired tombstone restores nothing and is reaped --------
        const staleEmail = "r4_stale@vitapstudent.ac.in";
        const staleHash = createHash("sha256").update(staleEmail).digest("hex");
        await tx`
          INSERT INTO public.account_tombstones
            (email_hash, caps, banned_loop_ids, expires_at)
          VALUES (
            ${staleHash},
            ${JSON.stringify({
              join: { count: 8, reset_at: new Date(Date.now() + 3600_000).toISOString() },
            })}::jsonb,
            ${[banLoop]}::uuid[],
            now() - interval '1 hour'
          )
        `;
        const stale = await makeUser(6, staleEmail);
        const staleCaps = await tx`
          SELECT key FROM public.rate_limits
          WHERE key LIKE ${"dbcap:%:" + stale}
        `;
        expect(staleCaps).toHaveLength(0);
        const staleBan = await tx`
          SELECT loop_id FROM public.loop_bans
          WHERE loop_id = ${banLoop} AND user_id = ${stale}
        `;
        expect(staleBan).toHaveLength(0);
        const staleTombstone = await tx`
          SELECT email_hash FROM public.account_tombstones
          WHERE email_hash = ${staleHash}
        `;
        expect(staleTombstone).toHaveLength(0);

        // --- 2e: authenticated clients cannot read tombstones ------------
        const [priv] = await tx<{ sel: boolean }[]>`
          SELECT has_table_privilege(
            'authenticated', 'public.account_tombstones', 'SELECT') AS sel
        `;
        expect(priv.sel).toBe(false);
        await impersonate(fresh);
        await expectReject(
          (sp) => sp`SELECT email_hash FROM public.account_tombstones`,
          /permission denied/i
        );
        await clearAuth();

        // --- 4a: fare edits consume quota, no-op updates are free --------
        const fareUser = await makeUser(7);
        await tx`
          INSERT INTO public.rate_limits (key, count, reset_at)
          VALUES (${"dbcap:fare:" + fareUser}, 19, now() + interval '12 hours')
        `;
        const [fare] = await tx<{ id: string }[]>`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type)
          VALUES (${fareUser}, 'Campus', 'Station', 100, 'auto')
          RETURNING id
        `;
        // Insert consumed the 20th slot; an in-place edit is the 21st post.
        await expectReject(
          (sp) => sp`
            UPDATE public.expected_fares SET to_location = 'Airport'
            WHERE id = ${fare.id}
          `,
          /posted in the last 24 hours \(edits count too\)/i
        );
        // No-op update (same values) stays free even at the cap.
        const noopFare = await tx`
          UPDATE public.expected_fares SET to_location = 'Station'
          WHERE id = ${fare.id} RETURNING id
        `;
        expect(noopFare).toHaveLength(1);

        // Legit edit under the cap works and consumes exactly one slot.
        const fareEditor = await makeUser(8);
        const [fare2] = await tx<{ id: string }[]>`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type)
          VALUES (${fareEditor}, 'Campus', 'Station', 100, 'auto')
          RETURNING id
        `;
        await tx`
          UPDATE public.expected_fares SET expected_fare = 120
          WHERE id = ${fare2.id}
        `;
        const [fareCount] = await tx<{ count: number }[]>`
          SELECT count FROM public.rate_limits
          WHERE key = ${"dbcap:fare:" + fareEditor}
        `;
        expect(fareCount.count).toBe(2);

        // --- 6: server-timestamp mark-read -------------------------------
        const chatHost = await makeUser(16);
        const chatRider = await makeUser(17);
        const stranger = await makeUser(18);
        const chatLoop = await makeLoop(chatHost, "Chat Read Ride");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${chatLoop}, ${chatRider})
        `;
        await tx`
          INSERT INTO public.messages (loop_id, user_id, content)
          VALUES (${chatLoop}, ${chatRider}, 'see you at the gate')
        `;

        await impersonate(chatHost);
        const unreadBefore = await tx<{ loop_id: string }[]>`
          SELECT loop_id FROM public.get_unread_loop_ids()
        `;
        expect(unreadBefore.map((r) => r.loop_id)).toContain(chatLoop);

        const before = Date.now();
        const [marked] = await tx<{ ts: Date | null }[]>`
          SELECT public.mark_chat_read(${chatLoop}) AS ts
        `;
        const after = Date.now();
        expect(marked.ts).not.toBeNull();
        const markedMs = new Date(marked.ts as Date).getTime();
        // Server clock: stamped during this call, not a client value.
        expect(markedMs).toBeGreaterThanOrEqual(before - 1000);
        expect(markedMs).toBeLessThanOrEqual(after + 1000);

        const unreadAfter = await tx<{ loop_id: string }[]>`
          SELECT loop_id FROM public.get_unread_loop_ids()
        `;
        expect(unreadAfter.map((r) => r.loop_id)).not.toContain(chatLoop);

        // Direct client-clock writes are denied outright now.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.chat_read_state (user_id, loop_id, last_read_at)
            VALUES (${chatHost}, ${chatLoop}, now() + interval '1 day')
            ON CONFLICT (user_id, loop_id)
            DO UPDATE SET last_read_at = EXCLUDED.last_read_at
          `,
          /permission denied/i
        );
        await expectReject(
          (sp) => sp`
            UPDATE public.chat_read_state
            SET last_read_at = now() + interval '1 day'
            WHERE user_id = ${chatHost} AND loop_id = ${chatLoop}
          `,
          /permission denied/i
        );
        await clearAuth();

        // Monotonic: a later mark never moves last_read_at backwards.
        await tx`
          UPDATE public.chat_read_state
          SET last_read_at = now() + interval '1 hour'
          WHERE user_id = ${chatHost} AND loop_id = ${chatLoop}
        `;
        await impersonate(chatHost);
        const [remarked] = await tx<{ ts: Date | null }[]>`
          SELECT public.mark_chat_read(${chatLoop}) AS ts
        `;
        expect(new Date(remarked.ts as Date).getTime()).toBeGreaterThan(
          Date.now() + 30 * 60 * 1000
        );
        await clearAuth();

        // Non-member: silent no-op, no row created for anyone.
        await impersonate(stranger);
        const [strangerMark] = await tx<{ ts: Date | null }[]>`
          SELECT public.mark_chat_read(${chatLoop}) AS ts
        `;
        expect(strangerMark.ts).toBeNull();
        await clearAuth();
        const strangerRows = await tx`
          SELECT user_id FROM public.chat_read_state
          WHERE user_id = ${stranger}
        `;
        expect(strangerRows).toHaveLength(0);

        // No caller: loud auth error, matching the board RPCs.
        await expectReject(
          (sp) => sp`SELECT public.mark_chat_read(${chatLoop})`,
          /authentication required/i
        );

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
