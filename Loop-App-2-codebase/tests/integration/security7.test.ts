import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Bypass regression tests for the security round (20261138):
 * A1 end-early report/no-show factory, A2 late-join phone harvest,
 * B2 server-stamped host edit/reset events, B3 structured chat cards.
 * All mutations roll back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("security round bypasses (20261138)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
  const uid = (n: number) =>
    `d7770000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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
  const rollback = async (fn: (tx: Tx) => Promise<void>) => {
    await sql
      .begin(async (tx) => {
        await fn(tx);
        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((e) => {
        if ((e as Error).message !== "ROLLBACK_FOR_TEST_ISOLATION") throw e;
      });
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
  const makeUser = async (tx: Tx, n: number, phone?: string) => {
    const id = uid(n);
    await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${`sec7_user${n}@vitapstudent.ac.in`})`;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no)
      VALUES (${id}, ${"Sec7 User " + n}, 'female', ${"24MIC" + String(7000 + n)})
    `;
    if (phone) {
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${id}, ${phone})`;
    }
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
  const makeLoop = async (
    tx: Tx,
    creator: string,
    opts: { depMins?: number; start?: string; destination?: string } = {}
  ) => {
    const dep = opts.depMins ?? 60;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, start_point, destination, participants_limit, status,
         departure_time, expires_at)
      VALUES (${creator}, ${opts.start ?? "Campus"},
              ${opts.destination ?? "Station"}, 10, 'open',
              now() + make_interval(mins => ${dep}),
              now() + make_interval(mins => ${dep + 300}))
      RETURNING id
    `;
    return row.id;
  };
  const contactsAs = async (tx: Tx, viewer: string, loop: string) => {
    await impersonate(tx, viewer);
    const rows = await tx<{ user_id: string }[]>`
      SELECT user_id FROM public.get_loop_contacts(${loop})`;
    await clearAuth(tx);
    return rows.map((r) => r.user_id).sort();
  };

  it("A1: ending a ride before departure cannot manufacture reports or no-shows", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 1);
      const victim = await makeUser(tx, 2);
      const ride = await makeLoop(tx, host, { depMins: 60 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${victim})`;

      // The A1 sequence: host ends the ride an hour before departure.
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${ride}`;
      await expectReject(
        tx,
        (sp) => sp`SELECT public.submit_report(${victim}, 'unsafe', NULL, ${ride})`,
        /only report a co-rider|after the ride departs/i
      );
      await expectReject(
        tx,
        (sp) => sp`SELECT public.mark_no_show(${ride}, ${victim})`,
        /not a member of this ride at departure|after the ride departs/i
      );
      await clearAuth(tx);
      // Eligibility is permanently absent, not just early: the effective
      // departure stays the scheduled one and the ride finished before it.
      const [elig] = await tx<{ v: string | null }[]>`
        SELECT loop_private.co_riders_present(${host}, ${victim}, ${ride}) AS v`;
      expect(elig.v).toBeNull();

      // Genuine flow still works: departed 30m ago, host ends it now.
      const real = await makeLoop(tx, host, { depMins: -30 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${real}, ${victim})`;
      // Both were in the ride before it departed (participation snapshot).
      await tx`UPDATE public.ride_participation
               SET joined_at = now() - interval '2 hours'
               WHERE loop_id = ${real}`;
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${real}`;
      const [report] = await tx<{ id: string }[]>`
        SELECT public.submit_report(${victim}, 'unsafe', NULL, ${real}) AS id`;
      expect(report.id).toBeTruthy();
      await clearAuth(tx);

      // Cancelled after departure grounds neither sanction.
      const cancelled = await makeLoop(tx, host, { depMins: -180 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${cancelled}, ${victim})`;
      await tx`UPDATE public.ride_participation
               SET joined_at = now() - interval '5 hours'
               WHERE loop_id = ${cancelled}`;
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelled}`;
      await expectReject(
        tx,
        (sp) => sp`SELECT public.submit_report(${victim}, 'unsafe', NULL, ${cancelled})`,
        /only report a co-rider/i
      );
      await expectReject(
        tx,
        (sp) => sp`SELECT public.mark_no_show(${cancelled}, ${victim})`,
        /only the ride host/i
      );
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("A2: late joiner cannot harvest numbers; re-consent unlocks pairwise", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 11, "9812345670");
      const member = await makeUser(tx, 12, "9812345671");
      const attacker = await makeUser(tx, 13); // no phone on file
      // Departure in 1h: reveal window already open.
      const ride = await makeLoop(tx, host, { depMins: 60 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${member})`;
      await tx`UPDATE public.loop_members SET phone_shared = true
               WHERE loop_id = ${ride}`;

      // Sharing ON with no own number: rejected on insert, update and RPC.
      await impersonate(tx, attacker);
      await expectReject(
        tx,
        (sp) => sp`INSERT INTO public.loop_members (loop_id, user_id, phone_shared)
                   VALUES (${ride}, ${attacker}, true)`,
        /add your phone number/i
      );
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${attacker})`;
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loop_members SET phone_shared = true
                   WHERE loop_id = ${ride} AND user_id = ${attacker}`,
        /add your phone number/i
      );
      await expectReject(
        tx,
        (sp) => sp`SELECT public.set_loop_phone_sharing(${ride}, true)`,
        /add your phone number/i
      );
      await clearAuth(tx);

      // Attacker adds a number and shares — still cannot see the cohort
      // that consented before they joined, on either read path.
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${attacker}, '9812345672')`;
      await impersonate(tx, attacker);
      await tx`SELECT public.set_loop_phone_sharing(${ride}, true)`;
      await clearAuth(tx);
      expect(await contactsAs(tx, attacker, ride)).toEqual([attacker]);
      await impersonate(tx, attacker);
      const direct = await tx<{ user_id: string }[]>`
        SELECT user_id FROM public.profile_contacts
        WHERE user_id IN (${host}, ${member}, ${attacker})`;
      expect(direct.map((r) => r.user_id)).toEqual([attacker]);
      await clearAuth(tx);

      // Existing sharers still see each other (they consented after
      // joining each other's cohort) — host sees member, not attacker
      // until... attacker consented after host joined, so host sees them.
      expect(await contactsAs(tx, host, ride)).toEqual(
        [host, member, attacker].sort()
      );

      // Host explicitly re-consents: attacker now sees host + self,
      // still not member, who has not re-consented.
      await impersonate(tx, host);
      await tx`SELECT public.set_loop_phone_sharing(${ride}, true)`;
      await clearAuth(tx);
      expect(await contactsAs(tx, attacker, ride)).toEqual(
        [host, attacker].sort()
      );
    });
  }, DB_TIMEOUT_MS);

  it("A2: members who joined before the window keep the normal mutual flow", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 21, "9876543220");
      const member = await makeUser(tx, 22, "9876543221");
      const ride = await makeLoop(tx, host, { depMins: 60 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${member})`;
      await tx`UPDATE public.loop_members SET phone_shared = true
               WHERE loop_id = ${ride}`;
      // Simulate time passage: both joined 3h ago (before the window
      // opened 1h ago) and consented then. joined_at is server-forced,
      // so backdating needs the trigger off — test-only time travel.
      await tx`ALTER TABLE public.loop_members
               DISABLE TRIGGER trg_force_server_timestamp`;
      await tx`UPDATE public.loop_members
               SET joined_at = now() - interval '3 hours',
                   phone_shared_at = now() - interval '3 hours'
               WHERE loop_id = ${ride}`;
      await tx`ALTER TABLE public.loop_members
               ENABLE TRIGGER trg_force_server_timestamp`;
      expect(await contactsAs(tx, host, ride)).toEqual([host, member].sort());
      expect(await contactsAs(tx, member, ride)).toEqual([host, member].sort());
    });
  }, DB_TIMEOUT_MS);

  it("B3: structured cards are DB-validated; plain text cannot forge them", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 31);
      const member = await makeUser(tx, 32);
      const ride = await makeLoop(tx, host, { depMins: 300 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${member})`;
      const returnRide = await makeLoop(tx, host, {
        depMins: 600,
        start: "Station",
        destination: "Campus",
      });
      const otherRide = await makeLoop(tx, member, {
        depMins: 600,
        start: "Station",
        destination: "Campus",
      });

      await impersonate(tx, member);
      // Member cannot post a host update.
      await expectReject(
        tx,
        (sp) => sp`INSERT INTO public.messages (loop_id, user_id, content, kind)
                   VALUES (${ride}, ${member}, '[Update] Ride updated by host: fake', 'host_update')`,
        /only the ride host/i
      );
      // Member cannot card the host's return ride as their own.
      await expectReject(
        tx,
        (sp) => sp`INSERT INTO public.messages (loop_id, user_id, content, kind, payload)
                   VALUES (${ride}, ${member}, 'x', 'return_trip',
                           jsonb_build_object('return_loop_id', ${returnRide}::uuid))`,
        /return ride is not valid/i
      );
      // Member's own reversed ride is a legitimate card, canonicalised.
      const [card] = await tx<{ content: string; payload: { return_loop_id: string } }[]>`
        INSERT INTO public.messages (loop_id, user_id, content, kind, payload)
        VALUES (${ride}, ${member}, 'anything typed', 'return_trip',
                jsonb_build_object('return_loop_id', ${otherRide}::uuid))
        RETURNING content, payload`;
      expect(card.content).toBe("Return trip available! Check it out");
      expect(card.payload.return_loop_id).toBe(otherRide);
      // Insane pin coordinates rejected; sane pin canonicalised.
      await expectReject(
        tx,
        (sp) => sp`INSERT INTO public.messages (loop_id, user_id, content, kind, payload)
                   VALUES (${ride}, ${member}, 'x', 'location_pin',
                           '{"lat": 999.9, "lng": 80.5}'::jsonb)`,
        /location pin is not valid/i
      );
      const [pin] = await tx<{ id: string; content: string }[]>`
        INSERT INTO public.messages (loop_id, user_id, content, kind, payload)
        VALUES (${ride}, ${member}, 'typed fake', 'location_pin',
                '{"lat": 16.5, "lng": 80.5}'::jsonb)
        RETURNING id, content`;
      expect(pin.content).toContain("q=16.5,80.5");
      // Plain text cannot smuggle a payload, and cards cannot be
      // re-kinded or edited into a different claim afterwards.
      await expectReject(
        tx,
        (sp) => sp`INSERT INTO public.messages (loop_id, user_id, content, kind, payload)
                   VALUES (${ride}, ${member}, 'x', 'text',
                           jsonb_build_object('return_loop_id', ${otherRide}::uuid))`,
        /plain messages cannot/i
      );
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.messages SET kind = 'text' WHERE id = ${pin.id}`,
        /cannot be changed/i
      );
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.messages SET content = 'moved pin'
                   WHERE id = ${pin.id}`,
        /cannot be edited/i
      );
      await clearAuth(tx);

      // Host update by the host works.
      await impersonate(tx, host);
      await tx`INSERT INTO public.messages (loop_id, user_id, content, kind)
               VALUES (${ride}, ${host}, '[Update] Ride updated by host:\n• Seats: 5', 'host_update')`;
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("B2: host edit/reset stamps are server-forced, not client-writable", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 41);
      const member = await makeUser(tx, 42);
      const ride = await makeLoop(tx, host, { depMins: 300 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id)
               VALUES (${ride}, ${member})`;

      const stamps = async () => {
        const [row] = await tx<
          { host_edited_at: string | null; phone_reset_at: string | null }[]
        >`SELECT host_edited_at, phone_reset_at FROM public.loops
          WHERE id = ${ride}`;
        return row;
      };
      expect((await stamps()).host_edited_at).toBeNull();

      // A typed announcement alone stamps nothing.
      await impersonate(tx, host);
      await tx`INSERT INTO public.messages (loop_id, user_id, content)
               VALUES (${ride}, ${host},
                       '[Update] Ride updated by host: Phone sharing reset: fake')`;
      await clearAuth(tx);
      expect((await stamps()).host_edited_at).toBeNull();
      expect((await stamps()).phone_reset_at).toBeNull();

      // Forged stamp values in an update are overwritten by the trigger:
      // a no-op edit keeps both stamps null.
      await impersonate(tx, host);
      await tx`UPDATE public.loops
               SET destination = destination,
                   host_edited_at = now(), phone_reset_at = now()
               WHERE id = ${ride}`;
      await clearAuth(tx);
      expect((await stamps()).host_edited_at).toBeNull();
      expect((await stamps()).phone_reset_at).toBeNull();

      // Real route edit stamps both (route change resets consent).
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET destination = 'Airport'
               WHERE id = ${ride}`;
      await clearAuth(tx);
      const after = await stamps();
      expect(after.host_edited_at).not.toBeNull();
      expect(String(after.phone_reset_at)).toBe(String(after.host_edited_at));

      // Seats-only edit moves host_edited_at, not phone_reset_at.
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET participants_limit = 9
               WHERE id = ${ride}`;
      await clearAuth(tx);
      const seats = await stamps();
      expect(String(seats.phone_reset_at)).toBe(String(after.phone_reset_at));
      expect(
        new Date(seats.host_edited_at as string).getTime()
      ).toBeGreaterThanOrEqual(new Date(after.host_edited_at as string).getTime());
    });
  }, DB_TIMEOUT_MS);
});
