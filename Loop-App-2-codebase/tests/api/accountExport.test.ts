import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];
const selectCalls: Array<{ table: string; columns: string }> = [];

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn((token: string) =>
        token === "valid-token"
          ? Promise.resolve({
              data: {
                user: {
                  id: "user-1",
                  email: "me@vitapstudent.ac.in",
                  created_at: "2026-01-01T00:00:00Z",
                  last_sign_in_at: "2026-01-02T00:00:00Z",
                },
              },
              error: null,
            })
          : Promise.resolve({
              data: { user: null },
              error: { message: "invalid" },
            })
      ),
    },
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn((columns: string) => {
        selectCalls.push({ table, columns });
        return chain;
      });
      chain.eq = vi.fn((column: string, value: unknown) => {
        eqCalls.push({ table, column, value });
        return chain;
      });
      chain.order = vi.fn(() => chain);
      chain.range = vi.fn(() =>
        Promise.resolve({
          data:
            table === "profiles"
              ? [{ id: "user-1", display_name: "Me" }]
              : [],
          error: null,
        })
      );
      return chain;
    }),
  })),
}));

vi.mock("@/lib/rateLimit", () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    count: 1,
    remaining: 4,
    resetInSeconds: 3600,
    resetAt: Date.now() + 3600000,
  })),
}));

import { GET } from "@/app/api/account/export/route";

function req(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/account/export", { headers });
}

describe("GET /api/account/export", () => {
  beforeEach(() => {
    eqCalls.length = 0;
    selectCalls.length = 0;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
  });

  it("rejects requests without a bearer token", async () => {
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("rejects an invalid token (identity is server-verified)", async () => {
    const res = await GET(req({ authorization: "Bearer forged-user-2" }));
    expect(res.status).toBe(401);
    expect(eqCalls).toHaveLength(0);
  });

  it("exports only the verified user's rows as a JSON download", async () => {
    const res = await GET(req({ authorization: "Bearer valid-token" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-disposition")).toMatch(
      /attachment; filename="loop-my-data-\d{4}-\d{2}-\d{2}\.json"/
    );
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body.account.id).toBe("user-1");
    expect(body.profile.display_name).toBe("Me");
    expect(body.scope).toMatch(/your own/i);
    // Ride Wanted was removed: no ride_wants section in the export.
    expect(body).not.toHaveProperty("ride_wants");
    expect(body.scope).not.toMatch(/ride wants/i);
    expect(body.excluded.join(" ")).toMatch(/push-notification/i);

    // Every table query was filtered to the verified user id.
    // 14 own-data tables (ride_intents removed with Ride Wanted).
    expect(eqCalls.length).toBeGreaterThanOrEqual(14);
    for (const call of eqCalls) {
      expect(call.value).toBe("user-1");
    }
    // Push keys/endpoint are never selected.
    const pushSelect = selectCalls.find(
      (c) => c.table === "push_subscriptions"
    );
    expect(pushSelect?.columns).not.toMatch(/endpoint|p256dh|auth/);
  });
});
