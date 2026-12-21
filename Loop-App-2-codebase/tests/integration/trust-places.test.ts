import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261129_trust_places.sql:
 *
 *   Reports: own-only insert/read (reported person and third parties
 *   read nothing), self-report / bad category / over-long note
 *   rejected, created_at server-forced (cannot backdate past the
 *   duplicate window), one report per pair per 7 days, 5 reports /
 *   24h cap, no client update/delete.
 *   Blocks: own-only read/delete (blocked person cannot see the
 *   row), self-block rejected, mutual join enforcement (blocked
 *   cannot join blocker's ride, blocker cannot join blocked's ride,
 *   generic rejection), existing membership not ejected but rejoin
 *   after leaving rejected, feed/search visibility (loops_select
 *   hides each other's live rides for non-members, joined rides stay
 *   readable), unblock restores visibility + joining, 20 blocks /
 *   24h cap and 200-block total cap.
 *
 * Common places are app-side (src/lib/places.ts, unit-tested in
 * tests/places.test.ts); routes stay free text, so there is no
 * places schema to test here.
 *
 * All mutations happen inside a transaction that is always rolled
 * back. Skipped automatically when TEST_DATABASE_URL is not set.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("trust pack: reports + blocks (20261129)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2910000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("reports: own-only, validated, duplicate window and daily cap", async () => {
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

        const makeUser = async (n: number) => {
          const id = uid(n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${"trust_user" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"Trust User " + n}, 'male')
          `;
          return id;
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

        const reporter = await makeUser(1);
        const reported = await makeUser(2);
        const third = await makeUser(3);
        const others: string[] = [];
        for (let n = 10; n < 16; n++) others.push(await makeUser(n));

        // Past co-ride: reporter hosted, everyone else rode along.
        const [ride] = await tx<{ id: string }[]>`
          INSERT INTO public.loops
            (creator_id, destination, participants_limit, status, departure_time, expires_at)
          VALUES (${reporter}, 'Station', 10, 'ended',
                  now() - interval '2 hours', now() + interval '3 hours')
          RETURNING id
        `;
        for (const member of [reported, third, ...others]) {
          await tx`
            INSERT INTO public.ride_participation (loop_id, user_id, role, departure_time, joined_at)
            VALUES (${ride.id}, ${member}, 'member', now() - interval '2 hours', now() - interval '3 hours')
          `;
        }
        await tx`
          UPDATE public.ride_participation
          SET joined_at = departure_time - interval '1 hour'
          WHERE loop_id = ${ride.id} AND user_id = ${reporter}
        `;

        await impersonate(reporter);
        // Direct inserts are revoked; submit_report is the only path.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_reports (reporter_id, reported_id, category)
            VALUES (${reporter}, ${reported}, 'unsafe')
          `,
          /permission denied/i
        );
        const [sentRow] = await tx<{ id: string }[]>`
          SELECT public.submit_report(${reported}, 'unsafe', '  drove dangerously  ', ${ride.id}) AS id
        `;
        const sent = { id: sentRow.id };
        const [sentMeta] = await tx<{ created_at: Date }[]>`
          SELECT created_at FROM public.user_reports WHERE id = ${sent.id}
        `;
        expect(new Date(sentMeta.created_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

        // Reporter reads their own report back (note trimmed).
        const own = await tx<{ note: string }[]>`
          SELECT note FROM public.user_reports WHERE id = ${sent.id}
        `;
        expect(own.map((r) => r.note)).toEqual(["drove dangerously"]);

        // Duplicate about the same person on the same ride: rejected.
        await expectReject(
          (sp) => sp`SELECT public.submit_report(${reported}, 'harassment', NULL, ${ride.id})`,
          /already reported this person/i
        );
        // Self-report, bad category, over-long note: rejected.
        await expectReject(
          (sp) => sp`SELECT public.submit_report(${reporter}, 'other', NULL, ${ride.id})`,
          /cannot report yourself/i
        );
        await expectReject(
          (sp) => sp`SELECT public.submit_report(${third}, 'rude', NULL, ${ride.id})`,
          /pick a reason/i
        );
        await expectReject(
          (sp) => sp`SELECT public.submit_report(${third}, 'other', ${"x".repeat(501)}, ${ride.id})`,
          /under 500 characters/i
        );
        // No direct edit/delete through the API (undo is the RPC).
        await expectReject(
          (sp) => sp`UPDATE public.user_reports SET note = 'changed' WHERE id = ${sent.id}`,
          /permission denied/i
        );
        await expectReject(
          (sp) => sp`DELETE FROM public.user_reports WHERE id = ${sent.id}`,
          /permission denied/i
        );
        await clearAuth();

        // The reported person and third parties read nothing.
        for (const viewer of [reported, third]) {
          await impersonate(viewer);
          const seen = await tx`SELECT id FROM public.user_reports WHERE id = ${sent.id}`;
          expect(seen).toHaveLength(0);
          await clearAuth();
        }

        // Daily cap: first report consumed one; 4 more pass, 6th rejected.
        await impersonate(reporter);
        for (const target of others.slice(0, 4)) {
          await tx`SELECT public.submit_report(${target}, 'no_show', NULL, ${ride.id})`;
        }
        await expectReject(
          (sp) => sp`SELECT public.submit_report(${others[4]}, 'no_show', NULL, ${ride.id})`,
          /too many reports/i
        );
        await clearAuth();

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);

  it("blocks: mutual join + feed hiding, existing membership kept, unblock restores", async () => {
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

        const makeUser = async (n: number) => {
          const id = uid(100 + n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${"trust_block" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"Trust Block " + n}, 'male')
          `;
          return id;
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

        const blocker = await makeUser(1);
        const blocked = await makeUser(2);
        const other = await makeUser(3);

        const makeLoop = async (creator: string, destination: string) => {
          const [loop] = await tx<{ id: string }[]>`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, ${destination}, 10, 'open',
                    now() + interval '2 days',
                    now() + interval '2 days' + interval '5 hours')
            RETURNING id
          `;
          return loop.id;
        };
        const blockerRide = await makeLoop(blocker, "Airport");
        const blockedRide = await makeLoop(blocked, "Vijayawada Railway Station");
        const otherRide = await makeLoop(other, "Guntur");

        const visibleRides = async (viewer: string) => {
          await impersonate(viewer);
          const rows = await tx<{ id: string }[]>`
            SELECT id FROM public.loops
            WHERE id IN (${blockerRide}, ${blockedRide}, ${otherRide})
          `;
          await clearAuth();
          return rows.map((r) => r.id).sort();
        };

        // Before the block, everyone sees all three live rides, and
        // the soon-to-be-blocked user joins the blocker's ride.
        expect(await visibleRides(blocked)).toEqual(
          [blockerRide, blockedRide, otherRide].sort()
        );
        await impersonate(blocked);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${blockerRide}, ${blocked})
        `;
        await clearAuth();

        // Self-block rejected; then the real block.
        await impersonate(blocker);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_blocks (blocker_id, blocked_id)
            VALUES (${blocker}, ${blocker})
          `,
          /cannot block yourself/i
        );
        await tx`
          INSERT INTO public.user_blocks (blocker_id, blocked_id)
          VALUES (${blocker}, ${blocked})
        `;
        const ownBlocks = await tx`
          SELECT blocked_id FROM public.user_blocks
        `;
        expect(ownBlocks).toHaveLength(1);
        await clearAuth();

        // The blocked person cannot see the block row, and cannot
        // delete it (matches zero rows).
        await impersonate(blocked);
        expect(await tx`SELECT * FROM public.user_blocks`).toHaveLength(0);
        const deleteAttempt = await tx`
          DELETE FROM public.user_blocks
          WHERE blocker_id = ${blocker} AND blocked_id = ${blocked}
          RETURNING blocked_id
        `;
        expect(deleteAttempt).toHaveLength(0);
        await clearAuth();

        // Existing membership is not ejected: the blocked user is
        // still a member and still reads the joined ride; the
        // blocker's feed hides the blocked host's ride, and the
        // blocked user's feed hides the blocker's other rides
        // (here: still a member, so this ride stays visible).
        const [membership] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.loop_members
          WHERE loop_id = ${blockerRide} AND user_id = ${blocked}
        `;
        expect(membership.n).toBe(1);
        expect(await visibleRides(blocker)).toEqual(
          [blockerRide, otherRide].sort()
        );
        expect(await visibleRides(blocked)).toEqual(
          [blockerRide, blockedRide, otherRide].sort()
        );
        expect(await visibleRides(other)).toEqual(
          [blockerRide, blockedRide, otherRide].sort()
        );

        // Mutual join enforcement: blocker cannot join blocked's
        // ride; an unrelated user still can join both.
        await impersonate(blocker);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${blockedRide}, ${blocker})
          `,
          /cannot join this ride/i
        );
        await clearAuth();
        await impersonate(other);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${blockedRide}, ${other})
        `;
        await clearAuth();

        // Blocked user leaves the blocker's ride: now the ride
        // disappears from their feed and rejoining is rejected.
        await impersonate(blocked);
        await tx`
          DELETE FROM public.loop_members
          WHERE loop_id = ${blockerRide} AND user_id = ${blocked}
        `;
        await clearAuth();
        expect(await visibleRides(blocked)).toEqual(
          [blockedRide, otherRide].sort()
        );
        await impersonate(blocked);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${blockerRide}, ${blocked})
          `,
          /cannot join this ride/i
        );
        await clearAuth();

        // Unblock restores visibility and joining.
        await impersonate(blocker);
        const unblocked = await tx`
          DELETE FROM public.user_blocks
          WHERE blocker_id = ${blocker} AND blocked_id = ${blocked}
          RETURNING blocked_id
        `;
        expect(unblocked).toHaveLength(1);
        await clearAuth();
        expect(await visibleRides(blocked)).toEqual(
          [blockerRide, blockedRide, otherRide].sort()
        );
        expect(await visibleRides(blocker)).toEqual(
          [blockerRide, blockedRide, otherRide].sort()
        );
        await impersonate(blocked);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${blockerRide}, ${blocked})
        `;
        await clearAuth();

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);

  it("block caps: 20 new blocks / 24h and 200 total", async () => {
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

        // 220 target profiles in bulk (owner inserts).
        await tx`
          INSERT INTO auth.users (id, email)
          SELECT ('d2911000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                 'trust_cap' || i || '@vitapstudent.ac.in'
          FROM generate_series(1, 220) AS i
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender)
          SELECT ('d2911000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                 'Trust Cap ' || i, 'male'
          FROM generate_series(1, 220) AS i
        `;
        const target = (i: number) =>
          `d2911000-0000-4000-8000-${String(i).padStart(12, "0")}`;

        const makeUser = async (n: number) => {
          const id = uid(200 + n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${"trust_capper" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"Trust Capper " + n}, 'male')
          `;
          return id;
        };

        // Daily cap: 20 blocks pass, the 21st in 24h is rejected,
        // and unblocking does not refund the quota.
        const dailyCapper = await makeUser(1);
        await impersonate(dailyCapper);
        for (let i = 1; i <= 20; i++) {
          await tx`
            INSERT INTO public.user_blocks (blocker_id, blocked_id)
            VALUES (${dailyCapper}, ${target(i)})
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_blocks (blocker_id, blocked_id)
            VALUES (${dailyCapper}, ${target(21)})
          `,
          /too many people blocked/i
        );
        await tx`
          DELETE FROM public.user_blocks
          WHERE blocker_id = ${dailyCapper} AND blocked_id = ${target(1)}
        `;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_blocks (blocker_id, blocked_id)
            VALUES (${dailyCapper}, ${target(22)})
          `,
          /too many people blocked/i
        );
        await clearAuth();

        // Total cap: seed 200 blocks with the guard disabled (owner
        // only; clients cannot do this), then the 201st is rejected
        // as list-full before consuming daily quota.
        const totalCapper = await makeUser(2);
        await tx`ALTER TABLE public.user_blocks DISABLE TRIGGER trg_guard_user_block_insert`;
        await tx`
          INSERT INTO public.user_blocks (blocker_id, blocked_id)
          SELECT ${totalCapper},
                 ('d2911000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
          FROM generate_series(1, 200) AS i
        `;
        await tx`ALTER TABLE public.user_blocks ENABLE TRIGGER trg_guard_user_block_insert`;
        await impersonate(totalCapper);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_blocks (blocker_id, blocked_id)
            VALUES (${totalCapper}, ${target(201)})
          `,
          /block list is full/i
        );
        await clearAuth();

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
