import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const ALERT_USER_ID = "44444444-4444-4444-8444-444444444444";
const BANNED_USER_ID = "55555555-5555-4555-8555-555555555555";
const MALE_USER_ID = "66666666-6666-4666-8666-666666666666";
const BLOCKED_USER_ID = "77777777-7777-4777-8777-777777777777";

const sendPushMock = vi.fn((_opts: { userIds: string[] }) =>
  Promise.resolve({
    sent: 1,
    failed: 0,
    pruned: 0,
    configured: true,
    sentUserIds: _opts.userIds,
    failedUserIds: [] as string[],
  })
);
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) =>
    sendPushMock(args[0] as { userIds: string[] }),
}));

const claimedSlots = new Set<string>();
vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  // Multi-request limits always allow; single-slot limits (the
  // route-alert re-push window) behave like the real store so the
  // dedupe tests exercise claim/release.
  checkRateLimit: vi.fn((key: string, maxRequests: number) => {
    if (maxRequests === 1) {
      if (claimedSlots.has(key)) {
        return Promise.resolve({
          allowed: false,
          count: 1,
          remaining: 0,
          resetInSeconds: 60,
          resetAt: Date.now() + 60000,
        });
      }
      claimedSlots.add(key);
    }
    return Promise.resolve({
      allowed: true,
      count: 1,
      remaining: 1,
      resetInSeconds: 60,
      resetAt: Date.now() + 60000,
    });
  }),
  releaseRateLimit: vi.fn((key: string) => {
    claimedSlots.delete(key);
    return Promise.resolve();
  }),
}));

// Mutable fixtures the mocked admin client reads.
const fixtures = {
  loop: null as Record<string, unknown> | null,
  rides: [] as Record<string, unknown>[],
  members: [] as { loop_id: string; user_id: string }[],
  alerts: [] as Record<string, unknown>[],
  bans: [] as { user_id: string }[],
  blocks: [] as { blocker_id: string; blocked_id: string }[],
  messages: [] as { id: string; content: string; created_at: string }[],
  bansError: false,
  blocksError: false,
  profiles: [] as { id: string; gender: string }[],
  alreadyClaimedReminderUsers: new Set<string>(),
  alreadyClaimedAlertIds: new Set<string>(),
  reminderClaims: [] as Record<string, unknown>[],
  alertClaims: [] as Record<string, unknown>[],
};

function builder(table: string) {
  const state: { op: string; payload: unknown } = { op: "select", payload: null };
  const resolve = () => {
    if (state.op === "upsert" && table === "departure_reminder_log") {
      const rows = (state.payload as { user_id: string }[]).filter(
        (r) => !fixtures.alreadyClaimedReminderUsers.has(r.user_id)
      );
      fixtures.reminderClaims.push(...rows);
      return { data: rows, error: null };
    }
    if (state.op === "upsert" && table === "route_alert_notifications") {
      const rows = (state.payload as { alert_id: string }[]).filter(
        (r) => !fixtures.alreadyClaimedAlertIds.has(r.alert_id)
      );
      fixtures.alertClaims.push(...rows);
      return { data: rows, error: null };
    }
    if (state.op === "delete") return { data: null, error: null };
    switch (table) {
      case "loops":
        return { data: fixtures.rides, error: null };
      case "loop_members":
        return { data: fixtures.members, error: null };
      case "route_alerts":
        return { data: fixtures.alerts, error: null };
      case "loop_bans":
        return fixtures.bansError
          ? { data: null, error: { message: "bans lookup exploded" } }
          : { data: fixtures.bans, error: null };
      case "user_blocks":
        return fixtures.blocksError
          ? { data: null, error: { message: "blocks lookup exploded" } }
          : { data: fixtures.blocks, error: null };
      case "messages":
        return { data: fixtures.messages, error: null };
      case "profiles":
        return { data: fixtures.profiles, error: null };
      default:
        return { data: [], error: null };
    }
  };
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "gt", "lte", "gte", "order", "limit", "range", "or"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.upsert = vi.fn((payload: unknown) => {
    state.op = "upsert";
    state.payload = payload;
    return chain;
  });
  chain.delete = vi.fn(() => {
    state.op = "delete";
    return chain;
  });
  chain.maybeSingle = vi.fn(() =>
    Promise.resolve({ data: fixtures.loop, error: null })
  );
  chain.then = (
    onFulfilled: (v: unknown) => unknown,
    onRejected?: (e: unknown) => unknown
  ) => Promise.resolve(resolve()).then(onFulfilled, onRejected);
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((_url: string, key: string) => {
    if (key === "anon-key") {
      return {
        auth: {
          getUser: vi.fn((token: string) =>
            token === "host-token"
              ? Promise.resolve({ data: { user: { id: HOST_ID } }, error: null })
              : Promise.resolve({ data: { user: null }, error: { message: "bad" } })
          ),
        },
      };
    }
    return {
      from: vi.fn((table: string) => builder(table)),
      rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    };
  }),
}));

function cronReq(secret: string | null) {
  return new NextRequest("http://localhost/api/cron/reminders", {
    method: "POST",
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });
}

function alertReq(token: string | null = "host-token") {
  return new NextRequest("http://localhost/api/push/notify-route-alert", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ loopId: LOOP_ID }),
  });
}

function dueRide(overrides: Record<string, unknown> = {}) {
  const departure = new Date(Date.now() + 30 * 60 * 1000);
  return {
    id: LOOP_ID,
    creator_id: HOST_ID,
    start_point: "VIT-AP Campus",
    destination: "Vijayawada Railway Station",
    status: "open",
    departure_time: departure.toISOString(),
    expires_at: new Date(departure.getTime() + 5 * 3600 * 1000).toISOString(),
    created_at: new Date().toISOString(),
    is_female_only: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sendPushMock.mockImplementation((_opts: { userIds: string[] }) =>
    Promise.resolve({
      sent: 1,
      failed: 0,
      pruned: 0,
      configured: true,
      sentUserIds: _opts.userIds,
      failedUserIds: [] as string[],
    })
  );
  claimedSlots.clear();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  delete process.env.REMINDERS_CRON_SECRET;
  fixtures.loop = null;
  fixtures.rides = [];
  fixtures.members = [];
  fixtures.alerts = [];
  fixtures.bans = [];
  fixtures.blocks = [];
  fixtures.messages = [];
  fixtures.bansError = false;
  fixtures.blocksError = false;
  fixtures.profiles = [];
  fixtures.alreadyClaimedReminderUsers = new Set();
  fixtures.alreadyClaimedAlertIds = new Set();
  fixtures.reminderClaims = [];
  fixtures.alertClaims = [];
});

describe("POST /api/cron/reminders", () => {
  it("fails closed (503) when the cron secret is not configured", async () => {
    const { POST } = await import("@/app/api/cron/reminders/route");
    const res = await POST(cronReq("anything"));
    expect(res.status).toBe(503);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer secret", async () => {
    process.env.REMINDERS_CRON_SECRET = "right-secret";
    const { POST } = await import("@/app/api/cron/reminders/route");
    const res = await POST(cronReq("wrong-secret"));
    expect(res.status).toBe(401);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("claims and pushes members + creator only, with honest minutes", async () => {
    process.env.REMINDERS_CRON_SECRET = "right-secret";
    fixtures.rides = [dueRide()];
    fixtures.members = [{ loop_id: LOOP_ID, user_id: MEMBER_ID }];
    const { POST } = await import("@/app/api/cron/reminders/route");
    const res = await POST(cronReq("right-secret"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, rides: 1, claimed: 2 });
    // Host (creator, not in loop_members fixture) + member; nobody else.
    expect(fixtures.reminderClaims.map((c) => c.user_id).sort()).toEqual(
      [HOST_ID, MEMBER_ID].sort()
    );
    expect(fixtures.reminderClaims.every((c) => c.kind === "60m")).toBe(true);
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    const sent = sendPushMock.mock.calls[0][0] as {
      userIds: string[];
      payload: { body: string };
    };
    expect(sent.userIds.sort()).toEqual([HOST_ID, MEMBER_ID].sort());
    expect(sent.payload.body).toContain("in about 30 minutes");
  });

  it("already-claimed members are not pushed again (dedupe)", async () => {
    process.env.REMINDERS_CRON_SECRET = "right-secret";
    fixtures.rides = [dueRide()];
    fixtures.members = [{ loop_id: LOOP_ID, user_id: MEMBER_ID }];
    fixtures.alreadyClaimedReminderUsers = new Set([HOST_ID, MEMBER_ID]);
    const { POST } = await import("@/app/api/cron/reminders/route");
    const res = await POST(cronReq("right-secret"));
    const body = await res.json();
    expect(body).toMatchObject({ success: true, claimed: 0, sent: 0 });
    expect(sendPushMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/push/notify-route-alert", () => {
  function setupAlertFixtures(overrides: Record<string, unknown> = {}) {
    const ride = dueRide(overrides);
    fixtures.loop = ride;
    const travelDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ride.departure_time as string));
    fixtures.alerts = [
      {
        id: "a1",
        user_id: ALERT_USER_ID,
        from_location: "vit ap campus",
        to_location: "BZA",
        travel_date: travelDate,
      },
      {
        id: "a2",
        user_id: HOST_ID, // host's own alert: excluded
        from_location: "VIT-AP Campus",
        to_location: "BZA",
        travel_date: travelDate,
      },
      {
        id: "a3",
        user_id: BANNED_USER_ID, // banned from this ride: excluded
        from_location: "VIT-AP Campus",
        to_location: "BZA",
        travel_date: travelDate,
      },
      {
        id: "a4",
        user_id: MALE_USER_ID,
        from_location: "VIT-AP Campus",
        to_location: "Airport", // route mismatch: excluded
        travel_date: travelDate,
      },
    ];
    fixtures.bans = [{ user_id: BANNED_USER_ID }];
  }

  it("only the host who just created the ride may trigger it", async () => {
    setupAlertFixtures({ creator_id: MEMBER_ID });
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("pushes only matching, eligible alert owners", async () => {
    setupAlertFixtures();
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    // Bare success only: claimed/sent/failed counts would let the host
    // probe how many private alerts match (and who is subscribed).
    expect(body).toEqual({ success: true });
    expect(fixtures.alertClaims.map((c) => c.user_id)).toEqual([ALERT_USER_ID]);
    const sent = sendPushMock.mock.calls[0][0] as { userIds: string[] };
    expect(sent.userIds).toEqual([ALERT_USER_ID]);
  });

  it("female-only rides only alert female students", async () => {
    setupAlertFixtures({ is_female_only: true });
    fixtures.alerts.push({
      id: "a5",
      user_id: MALE_USER_ID,
      from_location: "VIT-AP Campus",
      to_location: "BZA",
      travel_date: (fixtures.alerts[0] as { travel_date: string }).travel_date,
    });
    fixtures.profiles = [
      { id: ALERT_USER_ID, gender: "female" },
      { id: MALE_USER_ID, gender: "male" },
    ];
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    const body = await res.json();
    expect(body).toEqual({ success: true });
    expect(fixtures.alertClaims.map((c) => c.user_id)).toEqual([ALERT_USER_ID]);
  });

  it("duplicate claim does not re-push", async () => {
    setupAlertFixtures();
    fixtures.alreadyClaimedAlertIds = new Set(["a1"]);
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    const body = await res.json();
    expect(body).toEqual({ success: true });
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("fails closed when the ban lookup errors", async () => {
    setupAlertFixtures();
    fixtures.bansError = true;
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(500);
    expect(sendPushMock).not.toHaveBeenCalled();
    expect(fixtures.alertClaims).toEqual([]);
  });

  it("fails closed when the block lookup errors", async () => {
    setupAlertFixtures();
    fixtures.blocksError = true;
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(500);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("block pairs in either direction are never alerted", async () => {
    setupAlertFixtures();
    const travelDate = (fixtures.alerts[0] as { travel_date: string }).travel_date;
    fixtures.alerts.push(
      {
        id: "a6",
        user_id: BLOCKED_USER_ID, // host blocked them
        from_location: "VIT-AP Campus",
        to_location: "BZA",
        travel_date: travelDate,
      },
      {
        id: "a7",
        user_id: MEMBER_ID, // they blocked the host
        from_location: "VIT-AP Campus",
        to_location: "BZA",
        travel_date: travelDate,
      }
    );
    fixtures.blocks = [
      { blocker_id: HOST_ID, blocked_id: BLOCKED_USER_ID },
      { blocker_id: MEMBER_ID, blocked_id: HOST_ID },
    ];
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(fixtures.alertClaims.map((c) => c.user_id)).toEqual([ALERT_USER_ID]);
  });

  it("an old ride edited into the route triggers via its announcement", async () => {
    setupAlertFixtures({
      created_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
    });
    fixtures.messages = [
      {
        id: "m1",
        content: "[Update] Ride updated by host:\n• Destination: Vijayawada Railway Station",
        created_at: new Date().toISOString(),
      },
    ];
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(200);
    expect(fixtures.alertClaims.map((c) => c.user_id)).toEqual([ALERT_USER_ID]);
    expect(sendPushMock).toHaveBeenCalledTimes(1);
  });

  it("an old ride with no recent edit announcement cannot be replayed", async () => {
    setupAlertFixtures({
      created_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
    });
    fixtures.messages = [
      {
        id: "m1",
        content: "see you there",
        created_at: new Date().toISOString(),
      },
    ];
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    const res = await POST(alertReq());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("cancel/recreate does not re-push the same owner for the same date", async () => {
    setupAlertFixtures();
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    await POST(alertReq());
    expect(sendPushMock).toHaveBeenCalledTimes(1);

    // Host cancels and recreates an identical ride: new ride row, so
    // the (alert, ride) claim would not dedupe — the 24h
    // (host, owner, travel date) window must.
    fixtures.alertClaims = [];
    fixtures.alreadyClaimedAlertIds = new Set();
    const res = await POST(alertReq());
    expect(await res.json()).toEqual({ success: true });
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    expect(fixtures.alertClaims).toEqual([]);
  });

  it("a failed push releases the window so a retry can reach the owner", async () => {
    setupAlertFixtures();
    sendPushMock.mockImplementationOnce((_opts: { userIds: string[] }) =>
      Promise.resolve({
        sent: 0,
        failed: 1,
        pruned: 0,
        configured: true,
        sentUserIds: [] as string[],
        failedUserIds: _opts.userIds,
      })
    );
    const { POST } = await import("@/app/api/push/notify-route-alert/route");
    await POST(alertReq());
    expect(sendPushMock).toHaveBeenCalledTimes(1);

    // Claim was released by dispatch; window slot by the route.
    fixtures.alertClaims = [];
    const res = await POST(alertReq());
    expect(res.status).toBe(200);
    expect(sendPushMock).toHaveBeenCalledTimes(2);
  });
});
