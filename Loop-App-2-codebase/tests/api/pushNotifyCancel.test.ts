import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { buildCancelPushPayload, isRecentCancel } from "@/lib/pushNotifyCancel";
import { isRideExpired } from "@/lib/pushNotifyJoin";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const MEMBER2_ID = "44444444-4444-4444-8444-444444444444";

const sendPushMock = vi.fn((_opts: unknown) =>
  Promise.resolve({ sent: 2, failed: 0, pruned: 0, configured: true })
);
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) => sendPushMock(args[0]),
}));

const rateLimitMock = vi.fn((_key: string) =>
  Promise.resolve({ allowed: true, count: 1, remaining: 1, resetInSeconds: 60, resetAt: Date.now() + 60000 })
);
const releaseMock = vi.fn((_key: string) => Promise.resolve());
vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  checkRateLimit: (...args: unknown[]) => rateLimitMock(args[0] as string),
  releaseRateLimit: (...args: unknown[]) => releaseMock(args[0] as string),
}));

// Mutable fixtures the mocked admin client reads.
const fixtures = {
  loop: null as Record<string, unknown> | null,
  members: [] as { user_id: string }[],
};

function cancelledLoop(overrides: Record<string, unknown> = {}) {
  return {
    id: LOOP_ID,
    creator_id: HOST_ID,
    destination: "Vijayawada Station",
    status: "cancelled",
    status_changed_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((_url: string, key: string) => {
    if (key === "anon-key") {
      return {
        auth: {
          getUser: vi.fn((token: string) =>
            token === "host-token"
              ? Promise.resolve({ data: { user: { id: HOST_ID } }, error: null })
              : token === "member-token"
                ? Promise.resolve({ data: { user: { id: MEMBER_ID } }, error: null })
                : Promise.resolve({ data: { user: null }, error: { message: "bad" } })
          ),
        },
      };
    }
    return {
      from: vi.fn((table: string) => ({
        select: vi.fn(() => {
          if (table === "loops") {
            const c: Record<string, unknown> = {};
            c.eq = vi.fn(() => c);
  c.in = vi.fn(() => c);
            c.maybeSingle = vi.fn(() => Promise.resolve({ data: fixtures.loop, error: null }));
            return c;
          }
          if (table === "user_blocks") {
            const c: Record<string, unknown> = {};
            c.eq = vi.fn(() => c);
            c.in = vi.fn(() => Promise.resolve({ data: [], error: null }));
            return c;
          }
          // loop_members: awaited directly after .eq()
          return {
            eq: vi.fn(() => Promise.resolve({ data: fixtures.members, error: null })),
          };
        }),
      })),
    };
  }),
}));

function req(body: unknown, token: string | null = "host-token") {
  return new NextRequest("http://localhost/api/push/notify-cancel", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("push notify-cancel helpers", () => {
  it("builds fixed template copy with destination only", () => {
    expect(buildCancelPushPayload({ loopId: LOOP_ID, destination: "Campus" })).toEqual({
      title: "Ride cancelled",
      body: "Your ride to Campus was cancelled by the host.",
      url: `/?loop=${LOOP_ID}`,
      tag: `loop-cancel-${LOOP_ID}`,
    });
    expect(buildCancelPushPayload({ loopId: LOOP_ID, destination: null }).body).toBe(
      "Your ride was cancelled by the host."
    );
  });

  it("recency window rejects stale and missing timestamps", () => {
    const now = Date.now();
    expect(isRecentCancel(new Date(now - 5 * 60 * 1000).toISOString(), now)).toBe(true);
    expect(isRecentCancel(new Date(now - 2 * 60 * 60 * 1000).toISOString(), now)).toBe(false);
    expect(isRecentCancel(null, now)).toBe(false);
  });

  it("expiry check uses expires_at, not status", () => {
    const now = Date.now();
    expect(isRideExpired(new Date(now - 1000).toISOString(), now)).toBe(true);
    expect(isRideExpired(new Date(now + 1000).toISOString(), now)).toBe(false);
    expect(isRideExpired(null, now)).toBe(false);
  });
});

describe("POST /api/push/notify-cancel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    fixtures.loop = cancelledLoop();
    fixtures.members = [{ user_id: HOST_ID }, { user_id: MEMBER_ID }, { user_id: MEMBER2_ID }];
    rateLimitMock.mockImplementation(() =>
      Promise.resolve({ allowed: true, count: 1, remaining: 1, resetInSeconds: 60, resetAt: Date.now() + 60000 })
    );
    sendPushMock.mockImplementation(() =>
      Promise.resolve({ sent: 2, failed: 0, pruned: 0, configured: true })
    );
  });

  it("rejects unauthenticated callers", async () => {
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }, null));
    expect(res.status).toBe(401);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects client-supplied recipients/copy", async () => {
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID, userIds: [MEMBER_ID], title: "Fake", body: "x" }));
    expect(res.status).toBe(400);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("a joined member cannot trigger a cancel push", async () => {
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }, "member-token"));
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("does not notify (or consume dedupe) while the ride is still live", async () => {
    fixtures.loop = cancelledLoop({ status: "open" });
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
    // Only the overall per-caller budget was touched, not the dedupe slot.
    expect(rateLimitMock).not.toHaveBeenCalledWith(`push-notify-cancel:${LOOP_ID}`);
  });

  it("does not notify for a stale cancellation", async () => {
    fixtures.loop = cancelledLoop({
      status_changed_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    });
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("does not notify when the ride window already expired", async () => {
    fixtures.loop = cancelledLoop({
      expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
    });
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("notifies joined members (not the host) with server-derived template copy", async () => {
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    expect(sendPushMock).toHaveBeenCalledWith({
      userIds: [MEMBER_ID, MEMBER2_ID],
      payload: {
        title: "Ride cancelled",
        body: "Your ride to Vijayawada Station was cancelled by the host.",
        url: `/?loop=${LOOP_ID}`,
        tag: `loop-cancel-${LOOP_ID}`,
      },
    });
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("dedupes repeated cancel calls for the same ride", async () => {
    rateLimitMock.mockImplementation((key: string) =>
      Promise.resolve({
        allowed: key !== `push-notify-cancel:${LOOP_ID}`,
        count: 1,
        remaining: 0,
        resetInSeconds: 60,
        resetAt: Date.now() + 60000,
      })
    );
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("releases the dedupe slot on total send failure so a retry can land", async () => {
    sendPushMock.mockImplementation(() =>
      Promise.resolve({ sent: 0, failed: 2, pruned: 0, configured: true })
    );
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(releaseMock).toHaveBeenCalledWith(`push-notify-cancel:${LOOP_ID}`);
  });

  it("keeps the dedupe slot when nobody is subscribed", async () => {
    sendPushMock.mockImplementation(() =>
      Promise.resolve({ sent: 0, failed: 0, pruned: 0, configured: true })
    );
    const { POST } = await import("@/app/api/push/notify-cancel/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(releaseMock).not.toHaveBeenCalled();
  });
});
