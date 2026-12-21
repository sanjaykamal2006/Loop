import { describe, it, expect, vi, beforeEach } from "vitest";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const USER_A = "22222222-2222-4222-8222-222222222222";
const USER_B = "33333333-3333-4333-8333-333333333333";

const sendPushMock = vi.fn();
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) => sendPushMock(args[0]),
}));

/** Fake admin client recording claim upserts and claim-release deletes. */
function fakeAdminClient() {
  const deletes: { table: string; filters: [string, unknown][] }[] = [];
  const from = (table: string) => {
    const state: { op: string; payload: Record<string, unknown>[] } = {
      op: "select",
      payload: [],
    };
    const filters: [string, unknown][] = [];
    const chain: Record<string, unknown> = {};
    chain.upsert = vi.fn((payload: Record<string, unknown>[]) => {
      state.op = "upsert";
      state.payload = payload;
      return chain;
    });
    chain.delete = vi.fn(() => {
      state.op = "delete";
      return chain;
    });
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn((column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    });
    chain.in = vi.fn((column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    });
    chain.then = (
      onFulfilled: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown
    ) => {
      if (state.op === "delete") {
        deletes.push({ table, filters });
        return Promise.resolve({ data: null, error: null }).then(
          onFulfilled,
          onRejected
        );
      }
      return Promise.resolve({ data: state.payload, error: null }).then(
        onFulfilled,
        onRejected
      );
    };
    return chain;
  };
  return { client: { from } as never, deletes };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("dispatchDepartureReminder partial failure", () => {
  it("releases only the unreached member's claim for the next tick", async () => {
    sendPushMock.mockResolvedValue({
      sent: 1,
      failed: 1,
      pruned: 0,
      configured: true,
      sentUserIds: [USER_A],
      failedUserIds: [USER_B],
    });
    const { client, deletes } = fakeAdminClient();
    const { dispatchDepartureReminder } = await import(
      "@/lib/reminderDispatch"
    );
    const result = await dispatchDepartureReminder({
      adminClient: client,
      loopId: LOOP_ID,
      destination: "Airport",
      departureTime: new Date(Date.now() + 30 * 60_000).toISOString(),
      kind: "60m",
      memberIds: [USER_A, USER_B],
    });
    expect(result).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
    expect(deletes).toHaveLength(1);
    expect(deletes[0].table).toBe("departure_reminder_log");
    expect(deletes[0].filters).toContainEqual(["user_id", [USER_B]]);
  });

  it("keeps claims when nobody is subscribed (nothing to retry)", async () => {
    sendPushMock.mockResolvedValue({
      sent: 0,
      failed: 0,
      pruned: 0,
      configured: true,
      sentUserIds: [],
      failedUserIds: [],
    });
    const { client, deletes } = fakeAdminClient();
    const { dispatchDepartureReminder } = await import(
      "@/lib/reminderDispatch"
    );
    await dispatchDepartureReminder({
      adminClient: client,
      loopId: LOOP_ID,
      destination: "Airport",
      departureTime: new Date(Date.now() + 30 * 60_000).toISOString(),
      kind: "60m",
      memberIds: [USER_A],
    });
    expect(deletes).toEqual([]);
  });
});

describe("dispatchRouteAlertPush partial failure", () => {
  it("releases the unreached claim and reports the user for slot release", async () => {
    sendPushMock.mockResolvedValue({
      sent: 1,
      failed: 1,
      pruned: 0,
      configured: true,
      sentUserIds: [USER_A],
      failedUserIds: [USER_B],
    });
    const { client, deletes } = fakeAdminClient();
    const { dispatchRouteAlertPush } = await import("@/lib/reminderDispatch");
    const result = await dispatchRouteAlertPush({
      adminClient: client,
      loopId: LOOP_ID,
      startPoint: "VIT-AP Campus",
      destination: "Airport",
      matches: [
        { alertId: "alert-a", userId: USER_A },
        { alertId: "alert-b", userId: USER_B },
      ],
    });
    expect(result.failedUserIds).toEqual([USER_B]);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].table).toBe("route_alert_notifications");
    expect(deletes[0].filters).toContainEqual(["alert_id", ["alert-b"]]);
  });
});
