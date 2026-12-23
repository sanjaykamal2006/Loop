import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import postgres from "postgres";

/**
 * Live-database bypass tests for 20261130_block_everywhere_tombstone.sql
 * (REPORT_FRESH2 M1 + M2):
 *
 *   M1: a block separates the pair in third-party rides too — the
 *   blocked person cannot see or join (direct API or owner insert) a
 *   ride the blocker is merely a member of, and vice versa. If the
 *   block is created after both joined, both lose that ride's chat
 *   read/post/edit and each other's phone number (RPC + direct
 *   table), roster row and display profile, while other members and
 *   the host keep working; unblocking restores chat/phone.
 *   M2: delete + re-register with the same email restores blocks
 *   against the account (original timestamp, blocker cap untouched),
 *   reports about it (note dropped, reporter anonymised if they
 *   deleted first, duplicate window intact) and the user_report /
 *   user_block caps. Blocks/reports the evader made are not restored
 *   to them; a report they filed survives anonymised.
 *
 * All mutations happen inside a transaction that is always rolled
 * back. Skipped automatically when TEST_DATABASE_URL is not set.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("block everywhere + tombstone trust (20261130)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2300000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  const makeUser = async (tx: Tx, n: number, email?: string) => {
    const id = uid(n);
    await tx`
      INSERT INTO auth.users (id, email)
      VALUES (${id}, ${email ?? "block30_user" + n + "@vitapstudent.ac.in"})
    `;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender)
      VALUES (${id}, ${"Block30 User " + n}, 'male')
    `;
    await tx`
      INSERT INTO public.profile_contacts (user_id, phone_number)
      VALUES (${id}, ${"98765" + String(20000 + n)})
      ON CONFLICT (user_id) DO NOTHING
    `;
    return id;
  };

  const makeLoop = async (tx: Tx, creator: string) => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, destination, participants_limit, status, departure_time, expires_at)
      VALUES (${creator}, 'Station', 10, 'open',
              now() + interval '1 hour', now() + interval '6 hours')
      RETURNING id
    `;
    return row.id;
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

  const rollback = async (fn: (tx: Tx) => Promise<void>) => {
    await sql
      .begin(async (tx) => {
        await fn(tx);
        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  };

  it("M1: blocked person cannot see/join a third-party ride the blocker is a member of (and vice versa)", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 1);
      const blocker = await makeUser(tx, 2);
      const blocked = await makeUser(tx, 3);
      const other = await makeUser(tx, 4);

      // Third-party ride: blocker is only a member, host is neutral.
      const ride = await makeLoop(tx, host);
      await tx`
        INSERT INTO public.loop_members (loop_id, user_id) VALUES
          (${ride}, ${blocker}), (${ride}, ${other})
      `;
      // Second ride where the blocked person is the mere member.
      const ride2 = await makeLoop(tx, other);
      await tx`
        INSERT INTO public.loop_members (loop_id, user_id)
        VALUES (${ride2}, ${blocked})
      `;

      await impersonate(tx, blocker);
      await tx`
        INSERT INTO public.user_blocks (blocker_id, blocked_id)
        VALUES (${blocker}, ${blocked})
      `;
      await clearAuth(tx);

      const visible = async (viewer: string, loop: string) => {
        await impersonate(tx, viewer);
        const rows = await tx`SELECT id FROM public.loops WHERE id = ${loop}`;
        await clearAuth(tx);
        return rows.length;
      };

      // Feed/deep-link hiding is mutual and member-level now.
      expect(await visible(blocked, ride)).toBe(0);
      expect(await visible(blocker, ride2)).toBe(0);
      expect(await visible(other, ride)).toBe(1);
      expect(await visible(host, ride)).toBe(1);

      // Direct-API joins rejected generically, both directions.
      await impersonate(tx, blocked);
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${ride}, ${blocked})
        `,
        /cannot join this ride/i
      );
      await clearAuth(tx);
      await impersonate(tx, blocker);
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${ride2}, ${blocker})
        `,
        /cannot join this ride/i
      );
      await clearAuth(tx);

      // Owner/service-role insert bypass: the guard trigger rejects
      // even when RLS is not in play.
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${ride}, ${blocked})
        `,
        /cannot join this ride/i
      );

      // An unrelated user can still join both rides.
      const joiner = await makeUser(tx, 5);
      await impersonate(tx, joiner);
      await tx`
        INSERT INTO public.loop_members (loop_id, user_id)
        VALUES (${ride}, ${joiner})
      `;
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("M1: block after joining closes chat + phone + roster for both sides, others unaffected", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 101);
      const blocker = await makeUser(tx, 102);
      const blocked = await makeUser(tx, 103);
      const other = await makeUser(tx, 104);

      const ride = await makeLoop(tx, host);
      await tx`
        INSERT INTO public.loop_members (loop_id, user_id, phone_shared) VALUES
          (${ride}, ${blocker}, true), (${ride}, ${blocked}, true),
          (${ride}, ${other}, true)
      `;
      await tx`
        UPDATE public.loop_members SET phone_shared = true
        WHERE loop_id = ${ride} AND user_id = ${host}
      `;
      // Everyone re-consents with the full cohort present (20261138
      // pairwise rule: consent given before a member joined does not
      // reveal to that member until re-affirmed).
      await tx`
        UPDATE public.loop_members SET phone_shared = true
        WHERE loop_id = ${ride}
      `;

      const post = async (author: string, content: string) => {
        await impersonate(tx, author);
        const [row] = await tx<{ id: string }[]>`
          INSERT INTO public.messages (loop_id, user_id, content)
          VALUES (${ride}, ${author}, ${content})
          RETURNING id
        `;
        await clearAuth(tx);
        return row.id;
      };
      const msgBlocker = await post(blocker, "from blocker");
      const msgBlocked = await post(blocked, "from blocked");
      await post(other, "from other");

      const chatAs = async (viewer: string) => {
        await impersonate(tx, viewer);
        const rows = await tx<{ content: string }[]>`
          SELECT content FROM public.messages
          WHERE loop_id = ${ride} ORDER BY created_at, content
        `;
        await clearAuth(tx);
        return rows.map((r) => r.content);
      };
      const contactsAs = async (viewer: string) => {
        await impersonate(tx, viewer);
        const rows = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.get_loop_contacts(${ride})
        `;
        await clearAuth(tx);
        return rows.map((r) => r.user_id).sort();
      };

      // Before the block: chat and mutual phone reveal work.
      expect(await chatAs(blocked)).toHaveLength(3);
      expect(await contactsAs(blocker)).toEqual(
        [host, blocker, blocked, other].sort()
      );

      await impersonate(tx, blocker);
      await tx`
        INSERT INTO public.user_blocks (blocker_id, blocked_id)
        VALUES (${blocker}, ${blocked})
      `;
      await clearAuth(tx);

      // Both sides lose everyone else's chat (own messages stay
      // visible so delete-own works); host and other keep it.
      expect(await chatAs(blocker)).toEqual(["from blocker"]);
      expect(await chatAs(blocked)).toEqual(["from blocked"]);
      expect(await chatAs(other)).toHaveLength(3);
      expect(await chatAs(host)).toHaveLength(3);

      // Neither side can post (direct API); other/host still can.
      for (const author of [blocker, blocked]) {
        await impersonate(tx, author);
        await expectReject(
          tx,
          (sp) => sp`
            INSERT INTO public.messages (loop_id, user_id, content)
            VALUES (${ride}, ${author}, 'still here?')
          `,
          /cannot post in this ride|row-level security/i
        );
        await clearAuth(tx);
      }
      // Owner insert posted as the blocked user is rejected too.
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.messages (loop_id, user_id, content)
          VALUES (${ride}, ${blocked}, 'service bypass')
        `,
        /cannot post in this ride/i
      );
      await post(other, "other still here");

      // Editing own message is closed; deleting own still works.
      await impersonate(tx, blocker);
      const edited = await tx`
        UPDATE public.messages SET content = 'edited'
        WHERE id = ${msgBlocker} RETURNING id
      `;
      expect(edited).toHaveLength(0);
      await clearAuth(tx);
      await impersonate(tx, blocked);
      const deleted = await tx`
        DELETE FROM public.messages WHERE id = ${msgBlocked} RETURNING id
      `;
      expect(deleted).toHaveLength(1);
      await clearAuth(tx);

      // Phone never crosses the pair, even mutual share + 2h window.
      expect(await contactsAs(blocker)).toEqual([host, blocker, other].sort());
      expect(await contactsAs(blocked)).toEqual([host, blocked, other].sort());
      expect(await contactsAs(other)).toEqual(
        [host, blocker, blocked, other].sort()
      );
      await impersonate(tx, blocker);
      const direct = await tx<{ user_id: string }[]>`
        SELECT user_id FROM public.profile_contacts
        WHERE user_id IN (${blocker}, ${blocked}, ${other})
      `;
      expect(direct.map((r) => r.user_id).sort()).toEqual(
        [blocker, other].sort()
      );

      // Roster omits the pair other; display profile is hidden.
      const roster = await tx<{ user_id: string }[]>`
        SELECT user_id FROM public.get_loop_roster(${ride})
      `;
      expect(roster.map((r) => r.user_id)).not.toContain(blocked);
      const displayBlocked = await tx`
        SELECT id FROM public.get_display_profiles(ARRAY[${blocked}]::uuid[])
      `;
      expect(displayBlocked).toHaveLength(0);
      const displayOther = await tx`
        SELECT id FROM public.get_display_profiles(ARRAY[${other}]::uuid[])
      `;
      expect(displayOther).toHaveLength(1);
      await clearAuth(tx);

      // Unblock restores chat read/post and phone reveal.
      await impersonate(tx, blocker);
      await tx`
        DELETE FROM public.user_blocks
        WHERE blocker_id = ${blocker} AND blocked_id = ${blocked}
      `;
      await clearAuth(tx);
      expect((await chatAs(blocker)).length).toBeGreaterThan(0);
      expect(await contactsAs(blocker)).toContain(blocked);
      await post(blocked, "back again");
    });
  }, DB_TIMEOUT_MS);

  it("M2: blocks/reports/caps survive delete + re-register with the same email", async () => {
    await rollback(async (tx) => {
      const blocker = await makeUser(tx, 201);
      const reporter = await makeUser(tx, 202);
      const reporter2 = await makeUser(tx, 203);
      const target = await makeUser(tx, 204);
      const evaderEmail = "block30_evader@vitapstudent.ac.in";
      const evader = await makeUser(tx, 205, evaderEmail);

      const ride = await makeLoop(tx, blocker);

      await impersonate(tx, blocker);
      const [blockRow] = await tx<{ created_at: Date }[]>`
        INSERT INTO public.user_blocks (blocker_id, blocked_id)
        VALUES (${blocker}, ${evader})
        RETURNING created_at
      `;
      await clearAuth(tx);

      // Service-path report rows (eligibility is submit_report's job,
      // covered in tomorrow-round.test.ts; this test is tombstone carry).
      await tx`
        INSERT INTO public.user_reports
          (reporter_id, reported_id, category, note, loop_id)
        VALUES (${reporter}, ${evader}, 'unsafe', 'first secret note', ${ride})
      `;
      await tx`
        INSERT INTO public.user_reports
          (reporter_id, reported_id, category, note)
        VALUES (${reporter2}, ${evader}, 'harassment', 'second secret note')
      `;

      // The evader's own actions: a report and a block they made.
      await tx`
        INSERT INTO public.user_reports (reporter_id, reported_id, category)
        VALUES (${evader}, ${target}, 'spam_scam')
      `;
      await impersonate(tx, evader);
      await tx`
        INSERT INTO public.user_blocks (blocker_id, blocked_id)
        VALUES (${evader}, ${target})
      `;
      await clearAuth(tx);

      // Reporter2 deletes first: their report about the evader is
      // anonymised, not erased.
      await tx`DELETE FROM public.profiles WHERE id = ${reporter2}`;
      await tx`DELETE FROM auth.users WHERE id = ${reporter2}`;
      const anonymised = await tx<{ reporter_id: string | null; note: string }[]>`
        SELECT reporter_id, note FROM public.user_reports
        WHERE reported_id = ${evader} AND category = 'harassment'
      `;
      expect(anonymised).toHaveLength(1);
      expect(anonymised[0].reporter_id).toBeNull();
      expect(anonymised[0].note).toBe("second secret note");

      // Exhausted trust caps: exactly what deletion used to wipe.
      await tx`
        INSERT INTO public.rate_limits (key, count, reset_at) VALUES
          (${"dbcap:user_report:" + evader}, 5, now() + interval '12 hours'),
          (${"dbcap:user_block:" + evader}, 20, now() + interval '12 hours')
        ON CONFLICT (key) DO UPDATE
          SET count = EXCLUDED.count, reset_at = EXCLUDED.reset_at
      `;

      // Delete the evader (app order: profile, then auth).
      await tx`DELETE FROM public.profiles WHERE id = ${evader}`;
      await tx`DELETE FROM auth.users WHERE id = ${evader}`;

      const hash = createHash("sha256").update(evaderEmail).digest("hex");
      const [tombstone] = await tx<
        {
          blocked_by: { blocker_id: string }[];
          reports_about: { category: string }[];
          caps: Record<string, { count: number }>;
          expires_at: Date;
        }[]
      >`
        SELECT blocked_by, reports_about, caps, expires_at
        FROM public.account_tombstones WHERE email_hash = ${hash}
      `;
      expect(tombstone.blocked_by.map((b) => b.blocker_id)).toEqual([blocker]);
      expect(tombstone.reports_about.map((r) => r.category).sort()).toEqual([
        "harassment",
        "unsafe",
      ]);
      // Report note text is never copied into the tombstone.
      expect(JSON.stringify(tombstone)).not.toContain("secret note");
      expect(tombstone.caps.user_report.count).toBe(5);
      expect(tombstone.caps.user_block.count).toBe(20);
      expect(new Date(tombstone.expires_at).getTime()).toBeLessThanOrEqual(
        Date.now() + 62 * 24 * 60 * 60 * 1000 + 60_000
      );

      // Re-register the same email under a new uuid.
      const evader2 = await makeUser(tx, 206, evaderEmail);

      const after = await tx`
        SELECT email_hash FROM public.account_tombstones
        WHERE email_hash = ${hash}
      `;
      expect(after).toHaveLength(0);

      // Block restored with its original timestamp; the blocker's
      // own daily cap was not consumed again (still the 1 original).
      const restoredBlock = await tx<{ created_at: Date }[]>`
        SELECT created_at FROM public.user_blocks
        WHERE blocker_id = ${blocker} AND blocked_id = ${evader2}
      `;
      expect(restoredBlock).toHaveLength(1);
      expect(new Date(restoredBlock[0].created_at).getTime()).toBe(
        new Date(blockRow.created_at).getTime()
      );
      const [blockerCap] = await tx<{ count: number }[]>`
        SELECT count FROM public.rate_limits
        WHERE key = ${"dbcap:user_block:" + blocker}
      `;
      expect(blockerCap.count).toBe(1);

      // Reports restored: note dropped, live reporter kept, deleted
      // reporter anonymised, ride link kept.
      const restored = await tx<
        {
          reporter_id: string | null;
          category: string;
          note: string | null;
          loop_id: string | null;
        }[]
      >`
        SELECT reporter_id, category, note, loop_id
        FROM public.user_reports WHERE reported_id = ${evader2}
        ORDER BY category
      `;
      expect(restored).toHaveLength(2);
      expect(restored[0]).toMatchObject({
        reporter_id: null,
        category: "harassment",
        note: null,
        loop_id: null,
      });
      expect(restored[1]).toMatchObject({
        reporter_id: reporter,
        category: "unsafe",
        note: null,
        loop_id: ride,
      });

      // Participation evidence for the restored pair on that ride.
      await tx`
        INSERT INTO public.ride_participation (loop_id, user_id, role, departure_time, joined_at)
        VALUES (${ride}, ${reporter}, 'member', now() - interval '2 hours', now() - interval '3 hours'),
               (${ride}, ${evader2}, 'member', now() - interval '2 hours', now() - interval '3 hours')
        ON CONFLICT DO NOTHING
      `;
      // The restored report is active: re-reporting the same ride is
      // rejected as a duplicate (submit_report), direct insert denied.
      await impersonate(tx, reporter);
      await expectReject(
        tx,
        (sp) => sp`
          SELECT public.submit_report(${evader2}, 'unsafe', NULL, ${ride})
        `,
        /already reported this person/i
      );
      await clearAuth(tx);

      // The restored block actually separates: evader2 cannot join
      // the blocker's ride.
      await impersonate(tx, evader2);
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${ride}, ${evader2})
        `,
        /cannot join this ride/i
      );
      // Caps restored: exhausted report/block quotas still bind.
      await expectReject(
        tx,
        (sp) => sp`
          SELECT public.submit_report(${target}, 'other', NULL, ${ride})
        `,
        /too many reports|only report a co-rider/i
      );
      await expectReject(
        tx,
        (sp) => sp`
          INSERT INTO public.user_blocks (blocker_id, blocked_id)
          VALUES (${evader2}, ${target})
        `,
        /too many people blocked/i
      );
      // Own block list was not restored to the new account.
      const ownBlocks = await tx`SELECT blocked_id FROM public.user_blocks`;
      expect(ownBlocks).toHaveLength(0);
      await clearAuth(tx);

      // The report the evader filed survives anonymised, not
      // re-attributed to the new account.
      const filed = await tx<{ reporter_id: string | null }[]>`
        SELECT reporter_id FROM public.user_reports
        WHERE reported_id = ${target} AND category = 'spam_scam'
      `;
      expect(filed).toHaveLength(1);
      expect(filed[0].reporter_id).toBeNull();
    });
  }, DB_TIMEOUT_MS);
});
