import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261124 (UX round, area E):
 *   - The student who added a shared-directory entry can delete it, and
 *     its votes cascade away with it.
 *   - Bypass attempt: another signed-in student deleting the same entry
 *     directly (not via the UI) matches zero rows under RLS and changes
 *     nothing; UPDATE stays revoked for clients.
 *   - Private trusted drivers may be cabs ('cab' passes the widened
 *     CHECK; an unknown vehicle type still fails).
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Shared-driver adder delete (20261124)", () => {
  let sql: postgres.Sql;

  const uid = (n: number) =>
    `d2240000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("adder deletes own entry (votes cascade); others cannot", async () => {
    await sql.begin(async (tx) => {
      const makeUser = async (n: number) => {
        const id = uid(n);
        await tx`
          INSERT INTO auth.users (id, email)
          VALUES (${id}, ${"r6_user" + n + "@vitapstudent.ac.in"})
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender)
          VALUES (${id}, ${"R6 User " + n}, 'male')
          ON CONFLICT (id) DO NOTHING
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

      const adder = await makeUser(1);
      const other = await makeUser(2);

      // Adder lists a cab driver (vehicle_type 'car' in the shared table).
      await impersonate(adder);
      const [added] = await tx<{ id: string; created: boolean }[]>`
        SELECT * FROM public.add_shared_trusted_driver('Cab Kumar', 'car', '9876501234')
      `;
      expect(added.created).toBe(true);
      const driverId = added.id;
      await clearAuth();

      // Another student votes on it.
      await impersonate(other);
      await tx`
        INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
        VALUES (${driverId}, ${other}, 1)
      `;

      // Bypass: the other student tries to delete the entry directly.
      const bypass = await tx`
        DELETE FROM public.shared_trusted_drivers WHERE id = ${driverId}
        RETURNING id
      `;
      expect(bypass).toHaveLength(0);

      // Entries stay immutable for clients: UPDATE is not granted.
      let updateMessage = "";
      await tx
        .savepoint(async (sp) => {
          try {
            await sp`
              UPDATE public.shared_trusted_drivers
              SET driver_name = 'Hijacked' WHERE id = ${driverId}
            `;
          } catch (err) {
            updateMessage = (err as Error).message;
            throw err;
          }
        })
        .catch(() => {});
      expect(updateMessage).toMatch(/permission denied/i);
      await clearAuth();

      // Row and vote survived the bypass attempt.
      const [survivor] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.shared_trusted_drivers
        WHERE id = ${driverId}
      `;
      expect(survivor.n).toBe(1);
      const [votesBefore] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.shared_driver_votes
        WHERE driver_id = ${driverId}
      `;
      expect(votesBefore.n).toBe(1);

      // The adder deletes their own entry; votes cascade away.
      await impersonate(adder);
      const deleted = await tx`
        DELETE FROM public.shared_trusted_drivers WHERE id = ${driverId}
        RETURNING id
      `;
      expect(deleted).toHaveLength(1);
      await clearAuth();

      const [gone] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.shared_trusted_drivers
        WHERE id = ${driverId}
      `;
      expect(gone.n).toBe(0);
      const [votesAfter] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.shared_driver_votes
        WHERE driver_id = ${driverId}
      `;
      expect(votesAfter.n).toBe(0);

      // Private list: cab is allowed now, unknown types still rejected.
      await impersonate(adder);
      const [cab] = await tx<{ vehicle_type: string }[]>`
        INSERT INTO public.trusted_vehicles
          (user_id, driver_name, phone_number, vehicle_type)
        VALUES (${adder}, 'Private Cab', '9876501235', 'cab')
        RETURNING vehicle_type
      `;
      expect(cab.vehicle_type).toBe("cab");

      let checkMessage = "";
      await tx
        .savepoint(async (sp) => {
          try {
            await sp`
              INSERT INTO public.trusted_vehicles
                (user_id, driver_name, phone_number, vehicle_type)
              VALUES (${adder}, 'Truck Guy', '9876501236', 'truck')
            `;
          } catch (err) {
            checkMessage = (err as Error).message;
            throw err;
          }
        })
        .catch(() => {});
      expect(checkMessage).toMatch(/trusted_vehicles_vehicle_type_check/i);
      await clearAuth();

      throw new Error("__rollback__");
    }).catch((err: Error) => {
      if (err.message !== "__rollback__") throw err;
    });
  }, 60_000);
});
