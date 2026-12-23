import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261127 (fresh-eyes security majors 1-6):
 *   1. Ban trick: non-member target rejected, banned_by/created_at
 *      server-forced, banning grants no display-profile unlock,
 *      host-removal auto-ban still works, former member (messaged)
 *      can be banned after leaving.
 *   2. Roster PII only for members of a live, unexpired ride within 48h
 *      of departure; cancelled/far-future rides are display-only.
 *      Late joiners cannot read location pins from before they joined.
 *   3. First driver report hides the listing; adder sees own hidden
 *      listing and can delete it (number gone, report retained detached
 *      + reason scrubbed); direct name/phone enumeration is revoked;
 *      dedupe oracle is capped and leaks no hidden id.
 *   4. Reg-no unique case-insensitively and locked once set.
 *   5. Female-only flip-off blocked after members join; capacity shrink
 *      below roster blocked; route change resets phone consent.
 *   6. Broadcast fields reject phone/email PII at the DB.
 * Items 7 (SOS host reg-no) and 8 (whitelist caller) are app-side:
 * tests/freshSecurity.test.ts and the cleanup route tests.
 *
 * All mutations happen inside transactions that are always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Fresh security DB fixes (20261127)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
  const uid = (n: number) =>
    `d2710000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  type Tx = postgres.TransactionSql;

  const makeUser = async (
    tx: Tx,
    n: number,
    opts: { gender?: string; regNo?: string } = {}
  ) => {
    const id = uid(n);
    await tx`
      INSERT INTO auth.users (id, email)
      VALUES (${id}, ${"fresh_user" + n + "@vitapstudent.ac.in"})
    `;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no)
      VALUES (${id}, ${"Fresh User " + n}, ${opts.gender ?? "male"},
              ${opts.regNo ?? null})
    `;
    // Phone on file: sharing ON requires your own number (20261138).
    await tx`
      INSERT INTO public.profile_contacts (user_id, phone_number)
      VALUES (${id}, ${"98765" + String(10000 + n)})
    `;
    return id;
  };

  const impersonate = async (tx: Tx, id: string) => {
    await tx`SELECT set_config('request.jwt.claim.sub', ${id}, true)`;
    await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
    await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${id}::text, 'role', 'authenticated')::text, true)`;
    await tx`SET LOCAL ROLE authenticated`;
  };

  const clearAuth = async (tx: Tx) => {
    await tx`RESET ROLE`;
    await tx`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true)`;
    await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'service_role')::text, true)`;
  };

  const expectReject = async (
    tx: Tx,
    probe: (sp: Tx) => Promise<unknown>,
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

  const makeLoop = async (
    tx: Tx,
    host: string,
    opts: {
      departureInHours?: number;
      status?: string;
      femaleOnly?: boolean;
      destination?: string;
      limit?: number;
    } = {}
  ) => {
    const hours = opts.departureInHours ?? 24;
    const [loop] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, destination, start_point, participants_limit, status,
         is_female_only, departure_time, expires_at)
      VALUES (${host}, ${opts.destination ?? "Station"}, 'Campus Gate',
              ${opts.limit ?? 10}, ${opts.status ?? "open"},
              ${opts.femaleOnly ?? false},
              now() + (${hours} || ' hours')::interval,
              now() + (${hours} || ' hours')::interval + interval '5 hours')
      RETURNING id
    `;
    return loop.id;
  };

  it("1: ban guard forces fields, requires member evidence, grants no profile unlock", async () => {
    await sql.begin(async (tx) => {
      const host = await makeUser(tx, 1);
      const rider = await makeUser(tx, 2);
      const stranger = await makeUser(tx, 3);
      const loopId = await makeLoop(tx, host);
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${loopId}, ${rider})`;

      await impersonate(tx, host);
      // Stranger never joined: rejected even with forged banned_by.
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loop_bans (loop_id, user_id, banned_by, created_at)
          VALUES (${loopId}, ${stranger}, ${rider}, now() - interval '30 days')
        `,
        /current or former member/
      );
      // Member target with forged banned_by/created_at: both overwritten.
      await tx`
        INSERT INTO public.loop_bans (loop_id, user_id, banned_by, created_at)
        VALUES (${loopId}, ${rider}, ${stranger}, now() - interval '30 days')
      `;
      const [ban] = await tx<{ banned_by: string; fresh: boolean }[]>`
        SELECT banned_by, created_at > now() - interval '1 minute' AS fresh
        FROM public.loop_bans WHERE loop_id = ${loopId} AND user_id = ${rider}
      `;
      expect(ban.banned_by).toBe(host);
      expect(ban.fresh).toBe(true);

      // Remove the rider (auto-ban path) — ban row remains, and banning
      // alone no longer unlocks the display profile.
      await tx`DELETE FROM public.loop_members WHERE loop_id = ${loopId} AND user_id = ${rider}`;
      const display = await tx`
        SELECT id FROM public.get_display_profiles(ARRAY[${rider}]::uuid[])
      `;
      expect(display.length).toBe(0);
      // Public block/profile oracles are dropped (20261133); direct
      // profile reads are self-only.
      const direct = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.profiles WHERE id = ${rider}
      `;
      expect(direct[0].c).toBe(0);
      await clearAuth(tx);

      // Former member who messaged, then left: host can still ban.
      const leaver = await makeUser(tx, 4);
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${loopId}, ${leaver})`;
      await tx`
        INSERT INTO public.messages (loop_id, user_id, content)
        VALUES (${loopId}, ${leaver}, 'hello ride')
      `;
      await impersonate(tx, leaver);
      await tx`DELETE FROM public.loop_members WHERE loop_id = ${loopId} AND user_id = ${leaver}`;
      await impersonate(tx, host);
      await tx`
        INSERT INTO public.loop_bans (loop_id, user_id) VALUES (${loopId}, ${leaver})
      `;
      const bans = await tx`
        SELECT user_id FROM public.loop_bans WHERE loop_id = ${loopId}
      `;
      expect(bans.length).toBe(2);
      await clearAuth(tx);
      throw new Error("rollback");
    }).catch((e) => {
      if ((e as Error).message !== "rollback") throw e;
    });
  }, DB_TIMEOUT_MS);

  it("2: roster PII gating + late joiner cannot read earlier location pins", async () => {
    await sql.begin(async (tx) => {
      const host = await makeUser(tx, 11, { regNo: "24MIC0011" });
      const rider = await makeUser(tx, 12, { regNo: "24MIC0012" });
      const late = await makeUser(tx, 13, { regNo: "24MIC0013" });

      // Far-future ride: member roster is display-only.
      const farLoop = await makeLoop(tx, host, { departureInHours: 24 * 30 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${farLoop}, ${rider})`;
      await impersonate(tx, rider);
      let roster = await tx<{ user_id: string; reg_no: string | null }[]>`
        SELECT user_id, reg_no FROM public.get_loop_roster(${farLoop})
      `;
      expect(roster.length).toBeGreaterThan(0);
      expect(roster.filter((r) => r.user_id !== rider).every((r) => r.reg_no === null)).toBe(true); // own row full

      // Near ride: full PII for members.
      await clearAuth(tx);
      const nearLoop = await makeLoop(tx, host, { departureInHours: 24 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${nearLoop}, ${rider})`;
      await impersonate(tx, rider);
      roster = await tx<{ user_id: string; reg_no: string | null }[]>`
        SELECT user_id, reg_no FROM public.get_loop_roster(${nearLoop})
      `;
      expect(roster.find((r) => r.user_id === host)?.reg_no).toBe("24MIC0011");

      // Cancelled ride: display-only even for members, even near departure.
      await clearAuth(tx);
      const cancelledLoop = await makeLoop(tx, host, { departureInHours: 24 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${cancelledLoop}, ${rider})`;
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelledLoop}`;
      await impersonate(tx, rider);
      roster = await tx<{ user_id: string; reg_no: string | null }[]>`
        SELECT user_id, reg_no FROM public.get_loop_roster(${cancelledLoop})
      `;
      expect(roster.length).toBeGreaterThan(0);
      expect(roster.filter((r) => r.user_id !== rider).every((r) => r.reg_no === null)).toBe(true); // own row full

      // Pins: shared before the late joiner joined are invisible to them;
      // ordinary history and the host's view are unaffected.
      await clearAuth(tx);
      await tx`
        INSERT INTO public.messages (loop_id, user_id, content)
        VALUES (${nearLoop}, ${host},
                'Location shared: https://maps.google.com/maps?q=16.5,80.5'),
               (${nearLoop}, ${host}, 'meet at gate 2')
      `;
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${nearLoop}, ${late})`;
      await impersonate(tx, late);
      const lateSeen = await tx<{ content: string }[]>`
        SELECT content FROM public.messages WHERE loop_id = ${nearLoop}
      `;
      expect(lateSeen.some((m) => m.content.includes("maps.google"))).toBe(false);
      expect(lateSeen.some((m) => m.content === "meet at gate 2")).toBe(true);
      await impersonate(tx, host);
      const hostSeen = await tx<{ content: string }[]>`
        SELECT content FROM public.messages WHERE loop_id = ${nearLoop}
      `;
      expect(hostSeen.some((m) => m.content.includes("maps.google"))).toBe(true);
      await clearAuth(tx);
      throw new Error("rollback");
    }).catch((e) => {
      if ((e as Error).message !== "rollback") throw e;
    });
  }, DB_TIMEOUT_MS);

  it("3: first report hides driver; adder deletes; report retained detached; oracle bounded", async () => {
    await sql.begin(async (tx) => {
      const adder = await makeUser(tx, 21);
      const reporter = await makeUser(tx, 22);
      const prober = await makeUser(tx, 23);
      const phone = "9876500021";

      await impersonate(tx, adder);
      const [added] = await tx<{ id: string; created: boolean }[]>`
        SELECT * FROM public.add_shared_trusted_driver('Auto Kumar', 'auto', ${phone})
      `;
      expect(added.created).toBe(true);
      const driverId = added.id;

      await impersonate(tx, reporter);
      await tx`
        INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
        VALUES (${driverId}, ${reporter}, 1)
      `;
      await tx`
        INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
        VALUES (${driverId}, ${reporter}, 'not their number')
      `;

      // Hidden immediately: gone from other students' directory.
      const reporterView = await tx`
        SELECT id FROM public.get_shared_trusted_drivers() WHERE id = ${driverId}
      `;
      expect(reporterView.length).toBe(0);

      // Dedupe oracle: hidden listing owned by someone else -> no id.
      const [probe] = await tx<{ id: string | null; created: boolean }[]>`
        SELECT * FROM public.add_shared_trusted_driver('Probe', 'auto', ${phone})
      `;
      expect(probe.created).toBe(false);
      expect(probe.id).toBeNull();

      // Direct enumeration of name/phone is revoked.
      await expectReject(
        tx,
        (sp) => sp`SELECT phone_number FROM public.shared_trusted_drivers`,
        /permission denied/
      );
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.shared_trusted_drivers
            (driver_name, vehicle_type, phone_number, added_by)
          VALUES ('Direct', 'auto', '9876500099', ${reporter})
        `,
        /permission denied/
      );

      // Probe cap: 10 dedupe lookups per 24h, then rejected.
      await impersonate(tx, prober);
      for (let i = 0; i < 10; i++) {
        await tx`SELECT * FROM public.add_shared_trusted_driver('Probe', 'auto', ${phone})`;
      }
      await expectReject(
        tx,
        (sp) => sp`SELECT * FROM public.add_shared_trusted_driver('Probe', 'auto', ${phone})`,
        /Too many driver lookups/
      );

      // Adder sees own hidden listing and can delete it.
      await impersonate(tx, adder);
      const [mine] = await tx<{ is_hidden: boolean; can_delete: boolean }[]>`
        SELECT is_hidden, can_delete FROM public.get_shared_trusted_drivers()
        WHERE id = ${driverId}
      `;
      expect(mine.is_hidden).toBe(true);
      expect(mine.can_delete).toBe(true);
      const deleted = await tx`
        DELETE FROM public.shared_trusted_drivers WHERE id = ${driverId}
        RETURNING id
      `;
      expect(deleted.length).toBe(1);

      await clearAuth(tx);
      const gone = await tx`
        SELECT id FROM public.shared_trusted_drivers WHERE id = ${driverId}
      `;
      expect(gone.length).toBe(0);
      const votes = await tx`
        SELECT driver_id FROM public.shared_driver_votes WHERE driver_id = ${driverId}
      `;
      expect(votes.length).toBe(0);
      // Report retained, detached from the listing, reason scrubbed.
      const reports = await tx<
        { driver_id: string | null; reporter_id: string; reason: string | null }[]
      >`
        SELECT driver_id, reporter_id, reason
        FROM public.shared_driver_reports WHERE reporter_id = ${reporter}
      `;
      expect(reports.length).toBe(1);
      expect(reports[0].driver_id).toBeNull();
      expect(reports[0].reason).toBeNull();
      throw new Error("rollback");
    }).catch((e) => {
      if ((e as Error).message !== "rollback") throw e;
    });
  }, DB_TIMEOUT_MS);

  it("4: reg-no unique case-insensitively and locked once set", async () => {
    await sql.begin(async (tx) => {
      const a = await makeUser(tx, 31, { regNo: "24MIC0031" });
      const b = await makeUser(tx, 32);

      await impersonate(tx, b);
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.profiles SET reg_no = '24mic0031' WHERE id = ${b}`,
        /profiles_reg_no_lower_key/
      );
      // First claim from empty is allowed.
      await tx`UPDATE public.profiles SET reg_no = '24MIC0032' WHERE id = ${b}`;

      await impersonate(tx, a);
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.profiles SET reg_no = '24MIC9999' WHERE id = ${a}`,
        /cannot be modified once set/
      );
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.profiles SET reg_no = NULL WHERE id = ${a}`,
        /cannot be modified once set/
      );
      // Case-only change is the same reg-no.
      await tx`UPDATE public.profiles SET reg_no = '24mic0031' WHERE id = ${a}`;
      await clearAuth(tx);
      throw new Error("rollback");
    }).catch((e) => {
      if ((e as Error).message !== "rollback") throw e;
    });
  }, DB_TIMEOUT_MS);

  it("5+6: female-only lock, capacity floor, route consent reset, broadcast PII", async () => {
    await sql.begin(async (tx) => {
      const host = await makeUser(tx, 41, { gender: "female" });
      const rider = await makeUser(tx, 42, { gender: "female" });
      const loopId = await makeLoop(tx, host, {
        departureInHours: 1,
        femaleOnly: true,
        limit: 4,
      });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${loopId}, ${rider})`;
      await tx`
        UPDATE public.loop_members SET phone_shared = true WHERE loop_id = ${loopId}
      `;

      await impersonate(tx, host);
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loops SET is_female_only = false WHERE id = ${loopId}`,
        /Female-only cannot be turned off/
      );
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loops SET participants_limit = 1 WHERE id = ${loopId}`,
        /capacity cannot be below/
      );

      // Route change after reveal resets consent for everyone.
      await tx`UPDATE public.loops SET destination = 'Airport' WHERE id = ${loopId}`;
      await clearAuth(tx);
      let shared = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.loop_members
        WHERE loop_id = ${loopId} AND phone_shared
      `;
      expect(shared[0].n).toBe(0);

      // Start-point change resets too.
      await tx`
        UPDATE public.loop_members SET phone_shared = true WHERE loop_id = ${loopId}
      `;
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET start_point = 'Hostel D' WHERE id = ${loopId}`;
      await clearAuth(tx);
      shared = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.loop_members
        WHERE loop_id = ${loopId} AND phone_shared
      `;
      expect(shared[0].n).toBe(0);

      // Broadcast PII rejected on ride + fare fields.
      await impersonate(tx, host);
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loops
            (creator_id, destination, participants_limit, status,
             departure_time, expires_at)
          VALUES (${host}, 'Call 9876543210', 4, 'open',
                  now() + interval '1 day',
                  now() + interval '1 day' + interval '5 hours')
        `,
        /check_loops_broadcast_no_pii/
      );
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare)
          VALUES (${host}, 'Campus', 'victim@example.com', 200)
        `,
        /check_expected_fares_broadcast_no_pii/
      );
      const pii = await tx<{ a: boolean; b: boolean }[]>`
        SELECT public.broadcast_text_has_pii('Gate 2') AS a,
               public.broadcast_text_has_pii('+91 98765 43210') AS b
      `;
      expect(pii[0].a).toBe(false);
      expect(pii[0].b).toBe(true);
      await clearAuth(tx);
      throw new Error("rollback");
    }).catch((e) => {
      if ((e as Error).message !== "rollback") throw e;
    });
  }, DB_TIMEOUT_MS);
});
