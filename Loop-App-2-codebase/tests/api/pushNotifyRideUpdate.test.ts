import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const RETURN_ID = "44444444-4444-4444-8444-444444444444";

const sendPushMock = vi.fn((opts: { userIds: string[] }) =>
  Promise.resolve({
    sent: opts.userIds.length,
    failed: 0,
    pruned: 0,
    configured: true,
    sentUserIds: opts.userIds,
    failedUserIds: [] as string[],
  })
);
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) =>
    sendPushMock(args[0] as { userIds: string[] }),
}));

vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  checkRateLimit: vi.fn(() =>
    Promise.resolve({
      allowed: true,
      count: 1,
      remaining: 1,
      resetInSeconds: 60,
      resetAt: Date.now() + 60000,
    })
  ),
  releaseRateLimit: vi.fn(() => Promise.resolve()),
}));

const fixtures = {
  loop: null as Record<string, unknown> | null,
  returnLoop: null as Record<string, unknown> | null,
  members: [] as { user_id: string }[],
  messages: [] as { id: string; content?: string; payload?: { return_loop_id: string } | null; created_at: string }[],
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  let eqId: string | null = null;
  for (const method of ["select", "in", "order", "limit"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.eq = vi.fn((column: string, value: string) => {
    if (column === "id") eqId = value;
    return chain;
  });
  chain.maybeSingle = vi.fn(() =>
    Promise.resolve({
      data: eqId === RETURN_ID ? fixtures.returnLoop : fixtures.loop,
      error: null,
    })
  );
  chain.then = (
    onFulfilled: (v: unknown) => unknown,
    onRejected?: (e: unknown) => unknown
  ) =>
    Promise.resolve({
      data: table === "loop_members" ? fixtures.members : fixtures.messages,
      error: null,
    }).then(onFulfilled, onRejected);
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
    return { from: vi.fn((table: string) => builder(table)) };
  }),
}));

function req(token: string | null = "host-token") {
  return new NextRequest("http://localhost/api/push/notify-ride-update", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ loopId: LOOP_ID }),
  });
}

function liveLoop(overrides: Record<string, unknown> = {}) {
  return {
    id: LOOP_ID,
    creator_id: HOST_ID,
    destination: "Airport",
    status: "open",
    expires_at: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
    created_at: new Date().toISOString(),
    host_edited_at: new Date().toISOString(),
    phone_reset_at: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://localhost:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  fixtures.loop = liveLoop();
  fixtures.returnLoop = null;
  fixtures.members = [{ user_id: HOST_ID }, { user_id: MEMBER_ID }];
  fixtures.messages = [];
});

describe("POST /api/push/notify-ride-update", () => {
  it("pushes other members (not the host) with the consent-reset line", async () => {
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    const sent = sendPushMock.mock.calls[0][0] as unknown as {
      userIds: string[];
      payload: { title: string; body: string; tag: string };
    };
    expect(sent.userIds).toEqual([MEMBER_ID]);
    expect(sent.payload.title).toBe("Your ride was updated");
    expect(sent.payload.body).toContain("Phone sharing was reset to off");
    // No announcement text beyond the reset fact leaks into the push.
    expect(sent.payload.body).not.toContain("Schedule");
    expect(sent.payload.tag).toBe(`loop-ride-update-${LOOP_ID}`);
  });

  it("only the host may trigger it", async () => {
    fixtures.loop = liveLoop({ creator_id: MEMBER_ID });
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("a forged typed announcement prefix triggers nothing (B2)", async () => {
    fixtures.loop = liveLoop({ host_edited_at: null, phone_reset_at: null });
    fixtures.messages = [
      {
        id: "m1",
        content:
          "[Update] Ride updated by host: anything\nPhone sharing reset: fake",
        created_at: new Date().toISOString(),
      },
    ];
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("a stale edit stamp cannot be replayed", async () => {
    const stale = new Date(Date.now() - 30 * 60_000).toISOString();
    fixtures.loop = liveLoop({ host_edited_at: stale, phone_reset_at: stale });
    fixtures.messages = [];
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("return-trip announcement pushes members when the return ride is real", async () => {
    fixtures.loop = liveLoop({ host_edited_at: null, phone_reset_at: null });
    fixtures.messages = [
      {
        id: "m1",
        payload: { return_loop_id: RETURN_ID },
        created_at: new Date().toISOString(),
      },
    ];
    fixtures.returnLoop = {
      id: RETURN_ID,
      creator_id: HOST_ID,
      created_at: new Date().toISOString(),
    };
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(200);
    const sent = sendPushMock.mock.calls[0][0] as unknown as {
      userIds: string[];
      payload: { title: string };
    };
    expect(sent.userIds).toEqual([MEMBER_ID]);
    expect(sent.payload.title).toBe("Return trip added");
  });

  it("a fake return-trip announcement is rejected", async () => {
    fixtures.loop = liveLoop({ host_edited_at: null, phone_reset_at: null });
    fixtures.messages = [
      {
        id: "m1",
        payload: { return_loop_id: RETURN_ID },
        created_at: new Date().toISOString(),
      },
    ];
    fixtures.returnLoop = null;
    const { POST } = await import("@/app/api/push/notify-ride-update/route");
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });
});
