import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const CREATOR_ID = "22222222-2222-4222-8222-222222222222";
const JOINER_ID = "33333333-3333-4333-8333-333333333333";

const sendPushMock = vi.fn((_opts: unknown) => Promise.resolve({ sent: 1, failed: 0, pruned: 0 }));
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
  loop: { id: LOOP_ID, creator_id: CREATOR_ID, destination: "Vijayawada Station", status: "open", expires_at: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString() } as
    | Record<string, unknown>
    | null,
  membership: { loop_id: LOOP_ID, user_id: JOINER_ID, joined_at: new Date().toISOString() } as
    | Record<string, unknown>
    | null,
  profile: { display_name: "Asha" } as Record<string, unknown> | null,
};

function chain(result: unknown) {
  const c: Record<string, unknown> = {};
  c.eq = vi.fn(() => c);
  c.in = vi.fn(() => c);
  c.maybeSingle = vi.fn(() => Promise.resolve(result));
  return c;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((_url: string, key: string) => {
    if (key === "anon-key") {
      return {
        auth: {
          getUser: vi.fn((token: string) =>
            token === "joiner-token"
              ? Promise.resolve({ data: { user: { id: JOINER_ID } }, error: null })
              : Promise.resolve({ data: { user: null }, error: { message: "bad" } })
          ),
        },
      };
    }
    return {
      from: vi.fn((table: string) => ({
        select: vi.fn(() => {
          if (table === "loops") return chain({ data: fixtures.loop, error: null });
          if (table === "loop_members") return chain({ data: fixtures.membership, error: null });
          if (table === "user_blocks") return chain({ data: [], error: null });
          return chain({ data: fixtures.profile, error: null });
        }),
      })),
    };
  }),
}));

function req(body: unknown, token: string | null = "joiner-token") {
  return new NextRequest("http://localhost/api/push/notify-join", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/push/notify-join", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    fixtures.loop = { id: LOOP_ID, creator_id: CREATOR_ID, destination: "Vijayawada Station", status: "open", expires_at: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString() };
    fixtures.membership = { loop_id: LOOP_ID, user_id: JOINER_ID, joined_at: new Date().toISOString() };
    fixtures.profile = { display_name: "Asha" };
    rateLimitMock.mockImplementation(() =>
      Promise.resolve({ allowed: true, count: 1, remaining: 1, resetInSeconds: 60, resetAt: Date.now() + 60000 })
    );
    sendPushMock.mockImplementation(() => Promise.resolve({ sent: 1, failed: 0, pruned: 0 }));
  });

  it("rejects unauthenticated callers", async () => {
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }, null));
    expect(res.status).toBe(401);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects client-supplied recipients/copy", async () => {
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID, userIds: [CREATOR_ID], title: "Free money", body: "x" }));
    expect(res.status).toBe(400);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects oversized bodies before parsing", async () => {
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req(JSON.stringify({ loopId: LOOP_ID, pad: "x".repeat(4096) })));
    expect(res.status).toBe(413);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects callers who are not members of the ride", async () => {
    fixtures.membership = null;
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects replaying an old membership", async () => {
    fixtures.membership = {
      loop_id: LOOP_ID,
      user_id: JOINER_ID,
      joined_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("notifies only the creator with server-derived template copy", async () => {
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    expect(sendPushMock).toHaveBeenCalledWith({
      userIds: [CREATOR_ID],
      payload: {
        title: "New passenger on your ride",
        body: "Asha joined your ride to Vijayawada Station.",
        url: `/?loop=${LOOP_ID}`,
        tag: `loop-join-${LOOP_ID}`,
      },
    });
  });

  it("does not notify when the creator joins their own ride", async () => {
    fixtures.loop = { id: LOOP_ID, creator_id: JOINER_ID, destination: "Campus", status: "open", expires_at: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString() };
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("dedupes repeat notifications for the same caller and ride", async () => {
    rateLimitMock.mockImplementation((key: string) =>
      Promise.resolve({
        allowed: !key.endsWith(LOOP_ID),
        count: 1,
        remaining: 0,
        resetInSeconds: 60,
        resetAt: Date.now() + 60000,
      })
    );
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("does not notify when the ride window already expired (status still live)", async () => {
    fixtures.loop = {
      id: LOOP_ID,
      creator_id: CREATOR_ID,
      destination: "Vijayawada Station",
      status: "open",
      expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
    };
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("releases the dedupe slot on total send failure so a retry can land", async () => {
    sendPushMock.mockImplementation(() => Promise.resolve({ sent: 0, failed: 1, pruned: 0, configured: true }));
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(releaseMock).toHaveBeenCalledWith(`push-notify-join:${JOINER_ID}:${LOOP_ID}`);
  });

  it("keeps the dedupe slot when the host has no subscription", async () => {
    sendPushMock.mockImplementation(() => Promise.resolve({ sent: 0, failed: 0, pruned: 0, configured: true }));
    const { POST } = await import("@/app/api/push/notify-join/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(releaseMock).not.toHaveBeenCalled();
  });
});
