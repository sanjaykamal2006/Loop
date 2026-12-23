import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  buildChatPushPayload,
  chatPushCapKey,
  chatPushRecipientIds,
  CHAT_PUSH_CAP_WINDOW_MS,
} from "@/lib/pushNotifyChat";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const HOST_ID = "22222222-2222-4222-8222-222222222222";
const SENDER_ID = "33333333-3333-4333-8333-333333333333";
const MEMBER_ID = "44444444-4444-4444-8444-444444444444";

const sendPushMock = vi.fn((_opts: unknown) =>
  Promise.resolve({ sent: 2, failed: 0, pruned: 0, configured: true })
);
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) => sendPushMock(args[0]),
}));

const cappedKeys = new Set<string>();
const rateLimitMock = vi.fn((key: string, _max: number, _windowMs: number) =>
  Promise.resolve({
    allowed: !cappedKeys.has(key),
    count: 1,
    remaining: 0,
    resetInSeconds: 600,
    resetAt: Date.now() + 600_000,
  })
);
const releaseMock = vi.fn((_key: string) => Promise.resolve());
vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  checkRateLimit: (...args: unknown[]) =>
    rateLimitMock(args[0] as string, args[1] as number, args[2] as number),
  releaseRateLimit: (...args: unknown[]) => releaseMock(args[0] as string),
}));

const fixtures = {
  loop: {
    id: LOOP_ID,
    creator_id: HOST_ID,
    destination: "Vijayawada Station",
    status: "open",
    expires_at: new Date(Date.now() + 5 * 3600_000).toISOString(),
  } as Record<string, unknown> | null,
  members: [{ user_id: HOST_ID }, { user_id: SENDER_ID }, { user_id: MEMBER_ID }] as {
    user_id: string;
  }[],
  lastMessage: { id: "msg-1", created_at: new Date().toISOString() } as
    | Record<string, unknown>
    | null,
  callerId: SENDER_ID,
};

function chain(result: unknown) {
  const c: Record<string, unknown> = {};
  c.eq = vi.fn(() => c);
  c.in = vi.fn(() => c);
  c.order = vi.fn(() => c);
  c.limit = vi.fn(() => c);
  c.maybeSingle = vi.fn(() => Promise.resolve(result));
  // Awaitable for the members list query (no maybeSingle).
  c.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(result).then(resolve);
  return c;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((_url: string, key: string) => {
    if (key === "anon-key") {
      return {
        auth: {
          getUser: vi.fn((token: string) =>
            token === "sender-token"
              ? Promise.resolve({ data: { user: { id: fixtures.callerId } }, error: null })
              : Promise.resolve({ data: { user: null }, error: { message: "bad" } })
          ),
        },
      };
    }
    return {
      from: vi.fn((table: string) => ({
        select: vi.fn(() => {
          if (table === "loops") return chain({ data: fixtures.loop, error: null });
          if (table === "loop_members") return chain({ data: fixtures.members, error: null });
          if (table === "user_blocks") return chain({ data: [], error: null });
          return chain({ data: fixtures.lastMessage, error: null });
        }),
      })),
    };
  }),
}));

function req(body: unknown, token: string | null = "sender-token") {
  return new NextRequest("http://localhost/api/push/notify-chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("chat push helpers", () => {
  it("payload is generic: destination only, no sender, no message text", () => {
    const payload = buildChatPushPayload({ loopId: LOOP_ID, destination: "Vijayawada Station" });
    expect(payload).toEqual({
      title: "New message",
      body: "New message in your ride to Vijayawada Station",
      url: `/?loop=${LOOP_ID}`,
      tag: `loop-chat-${LOOP_ID}`,
    });
    // The builder has no parameter that could carry sender/text.
    expect(buildChatPushPayload.length).toBe(1);
    expect(JSON.stringify(payload)).not.toMatch(/sender|content/i);
  });

  it("recipients exclude the sender, dedupe, and include a host with no member row", () => {
    expect(
      chatPushRecipientIds({
        memberIds: [SENDER_ID, MEMBER_ID, MEMBER_ID, null],
        creatorId: HOST_ID,
        senderId: SENDER_ID,
      })
    ).toEqual([MEMBER_ID, HOST_ID]);
    expect(
      chatPushRecipientIds({
        memberIds: [HOST_ID, MEMBER_ID],
        creatorId: HOST_ID,
        senderId: HOST_ID,
      })
    ).toEqual([MEMBER_ID]);
  });

  it("cap is one per ride per recipient per 10 minutes", () => {
    expect(CHAT_PUSH_CAP_WINDOW_MS).toBe(10 * 60 * 1000);
    expect(chatPushCapKey(LOOP_ID, MEMBER_ID)).toBe(
      `push-notify-chat:${LOOP_ID}:${MEMBER_ID}`
    );
  });
});

describe("POST /api/push/notify-chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cappedKeys.clear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    fixtures.loop = {
      id: LOOP_ID,
      creator_id: HOST_ID,
      destination: "Vijayawada Station",
      status: "open",
      expires_at: new Date(Date.now() + 5 * 3600_000).toISOString(),
    };
    fixtures.members = [{ user_id: HOST_ID }, { user_id: SENDER_ID }, { user_id: MEMBER_ID }];
    fixtures.lastMessage = { id: "msg-1", created_at: new Date().toISOString() };
    fixtures.callerId = SENDER_ID;
    sendPushMock.mockImplementation(() =>
      Promise.resolve({ sent: 2, failed: 0, pruned: 0, configured: true })
    );
  });

  it("rejects unauthenticated callers", async () => {
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }, null));
    expect(res.status).toBe(401);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects smuggled sender/message/recipient fields", async () => {
    const { POST } = await import("@/app/api/push/notify-chat/route");
    for (const extra of [
      { content: "meet at gate 2" },
      { message: "hi" },
      { senderName: "Asha" },
      { userIds: [MEMBER_ID] },
      { title: "x", body: "y" },
    ]) {
      const res = await POST(req({ loopId: LOOP_ID, ...extra }));
      expect(res.status).toBe(400);
    }
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects non-members", async () => {
    fixtures.callerId = "99999999-9999-4999-8999-999999999999";
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("rejects when the caller has not just sent a message", async () => {
    fixtures.lastMessage = {
      id: "msg-old",
      created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    expect(res.status).toBe(403);
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("pings other members only, with generic copy and no sender/text", async () => {
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform response (B1)
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    const call = sendPushMock.mock.calls[0][0] as {
      userIds: string[];
      payload: Record<string, string>;
    };
    expect(call.userIds).toEqual([HOST_ID, MEMBER_ID]);
    expect(call.userIds).not.toContain(SENDER_ID);
    expect(call.payload.body).toBe("New message in your ride to Vijayawada Station");
    expect(JSON.stringify(call.payload)).not.toContain(SENDER_ID);
    // Cap slots claimed per recipient, 1 per 10 minutes.
    expect(rateLimitMock).toHaveBeenCalledWith(
      `push-notify-chat:${LOOP_ID}:${HOST_ID}`,
      1,
      CHAT_PUSH_CAP_WINDOW_MS
    );
    expect(rateLimitMock).toHaveBeenCalledWith(
      `push-notify-chat:${LOOP_ID}:${MEMBER_ID}`,
      1,
      CHAT_PUSH_CAP_WINDOW_MS
    );
  });

  it("capped recipient is skipped; uncapped recipients still pinged", async () => {
    cappedKeys.add(`push-notify-chat:${LOOP_ID}:${HOST_ID}`);
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform response (B1)
    const call = sendPushMock.mock.calls[0][0] as { userIds: string[] };
    expect(call.userIds).toEqual([MEMBER_ID]);
  });

  it("all recipients capped: nothing sent, uniform response", async () => {
    cappedKeys.add(`push-notify-chat:${LOOP_ID}:${HOST_ID}`);
    cappedKeys.add(`push-notify-chat:${LOOP_ID}:${MEMBER_ID}`);
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true }); // uniform: no block/subscription oracle (B1)
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it("total send failure releases cap slots for retry", async () => {
    sendPushMock.mockImplementation(() =>
      Promise.resolve({ sent: 0, failed: 2, pruned: 0, configured: true })
    );
    const { POST } = await import("@/app/api/push/notify-chat/route");
    const res = await POST(req({ loopId: LOOP_ID }));
    expect(res.status).toBe(200);
    expect(releaseMock).toHaveBeenCalledWith(`push-notify-chat:${LOOP_ID}:${HOST_ID}`);
    expect(releaseMock).toHaveBeenCalledWith(`push-notify-chat:${LOOP_ID}:${MEMBER_ID}`);
  });
});
