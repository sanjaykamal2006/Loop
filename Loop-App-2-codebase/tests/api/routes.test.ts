import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Mock supabase client module
vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        limit: vi.fn(() => Promise.resolve({ error: null })),
      })),
    })),
  },
}));


// Account-deletion stubs: avatar Storage API + reactions scan.
const avatarStorageStub = () => ({
  from: vi.fn(() => ({
    list: vi.fn(() => Promise.resolve({ data: [], error: null })),
    remove: vi.fn(() => Promise.resolve({ data: [], error: null })),
  })),
});
const emptyReactionsSelect = () => ({
  not: vi.fn(() => ({
    order: vi.fn(() => ({
      range: vi.fn(() => Promise.resolve({ data: [], error: null })),
    })),
  })),
});

const createDefaultMockClient = () => ({
  auth: {
    getUser: vi.fn((token: string) => {
      if (token === "valid_user_token") {
        return Promise.resolve({
          data: {
            user: {
              id: "user_123",
              email: "user@vitapstudent.ac.in",
              last_sign_in_at: new Date().toISOString(),
            },
          },
          error: null,
        });
      }
      return Promise.resolve({ data: { user: null }, error: { message: "Invalid token" } });
    }),
    admin: {
      deleteUser: vi.fn(() => Promise.resolve({ error: null })),
    },
    signInWithPassword: vi.fn(() =>
      Promise.resolve({ data: { user: { id: "user_123" } }, error: null })
    ),
  },
  from: vi.fn(() => ({
    select: vi.fn(() => {
      // Thenable count chain: awaitable directly, and after .eq/.in.
      const chain: any = {
        count: 7,
        error: null,
        data: [],
        eq: vi.fn(() => ({
          ...chain,
          neq: vi.fn(() => Promise.resolve({ data: [] })),
          maybeSingle: vi.fn(() => Promise.resolve({ data: null })),
          then: (resolve: any) => resolve({ count: 7, error: null, data: [] }),
        })),
        in: vi.fn(() => Promise.resolve({ count: 7, error: null })),
        not: vi.fn(() => ({
          order: vi.fn(() => ({
            range: vi.fn(() => Promise.resolve({ data: [], error: null })),
          })),
        })),
        then: (resolve: any) => resolve({ count: 7, error: null, data: [] }),
      };
      return chain;
    }),
    update: vi.fn(() => ({
      eq: vi.fn(() => Promise.resolve({ error: null })),
    })),
    insert: vi.fn(() => Promise.resolve({ error: null })),
    delete: vi.fn(() => ({
      eq: vi.fn(() => Promise.resolve({ error: null })),
      lt: vi.fn(() => Promise.resolve({ error: null })),
    })),
  })),
  rpc: vi.fn(() => Promise.resolve({ error: null })),
  storage: avatarStorageStub(),
});

// Mock @supabase/supabase-js createClient
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => createDefaultMockClient()),
}));

// Mock syncWhitelist
vi.mock("@/lib/syncWhitelist", () => ({
  syncWhitelistToDatabase: vi.fn(() => Promise.resolve({ success: true, syncedEmails: ["advisor@example.com"] })),
}));

// Mock rateLimit
vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  checkRateLimit: vi.fn(() => Promise.resolve({ allowed: true, resetInSeconds: 60, resetAt: Date.now() + 60000 })),
  releaseRateLimit: vi.fn(() => Promise.resolve()),
}));

describe("API Routes Test Suite", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { createClient } = await import("@supabase/supabase-js");
    vi.mocked(createClient).mockImplementation(createDefaultMockClient as any);
  });

  describe("GET /api/keep-alive", () => {
    it("returns 200 with healthy status on successful rpc ping", async () => {
      const { supabase } = await import("@/lib/supabase");
      vi.mocked(supabase.rpc).mockResolvedValueOnce({
        data: { status: "healthy" },
        error: null,
      } as any);

      const { GET } = await import("@/app/api/keep-alive/route");
      const res = await GET(new NextRequest("http://localhost/api/keep-alive"));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe("healthy");
      expect(body.message).toContain("Database connection ping successful");
    });

    it("returns 503 if rpc fails (no anon loops fallback: RLS can never allow it)", async () => {
      const { supabase } = await import("@/lib/supabase");
      vi.mocked(supabase.rpc).mockResolvedValueOnce({
        data: null,
        error: { message: "RPC not found" } as any,
      } as any);

      const { GET } = await import("@/app/api/keep-alive/route");
      const res = await GET(new NextRequest("http://localhost/api/keep-alive"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.status).toBe("unhealthy");
    });

    it("returns 503 when the rpc health check fails", async () => {
      const { supabase } = await import("@/lib/supabase");
      vi.mocked(supabase.rpc).mockResolvedValueOnce({
        data: null,
        error: { message: "RPC failed" } as any,
      } as any);
      const { GET } = await import("@/app/api/keep-alive/route");
      const res = await GET(new NextRequest("http://localhost/api/keep-alive"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.status).toBe("unhealthy");
      expect(body.message).toBe("Database health check failed");
    });

    it("returns 500 when keep-alive throws an unhandled exception", async () => {
      const { supabase } = await import("@/lib/supabase");
      vi.mocked(supabase.rpc).mockImplementationOnce(() => {
        throw new Error("Fatal socket crash");
      });

      const { GET } = await import("@/app/api/keep-alive/route");
      const res = await GET(new NextRequest("http://localhost/api/keep-alive"));
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body.status).toBe("error");
      expect(body.message).toBe("Keep-alive service error");
    });

    it("fails fast with 503 when the upstream ping hangs", async () => {
      vi.useFakeTimers();
      try {
        const { supabase } = await import("@/lib/supabase");
        vi.mocked(supabase.rpc).mockReturnValueOnce(
          new Promise(() => {}) as any
        );

        const { GET } = await import("@/app/api/keep-alive/route");
        const pending = GET(new NextRequest("http://localhost/api/keep-alive"));
        await vi.advanceTimersByTimeAsync(3001);
        const res = await pending;
        const body = await res.json();

        expect(res.status).toBe(503);
        expect(body.status).toBe("unhealthy");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("GET /api/admin/stats", () => {
    it("returns 401 when authorization header is missing or invalid", async () => {
      process.env.ADMIN_STATS_SECRET = "test-supersecret12345678";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const { GET } = await import("@/app/api/admin/stats/route");
      const req = new NextRequest("http://localhost/api/admin/stats", {
        headers: { authorization: "Bearer wrongtoken1234567" },
      });

      const res = await GET(req);
      expect(res.status).toBe(401);
    });

    it("returns 200 when valid admin bearer token is provided", async () => {
      const secret = "testsecrettoken12345678";
      process.env.ADMIN_STATS_SECRET = secret;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const { GET } = await import("@/app/api/admin/stats/route");
      const req = new NextRequest("http://localhost/api/admin/stats", {
        headers: { authorization: `Bearer ${secret}` },
      });

      const res = await GET(req);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.counts).toBeDefined();
      expect(body.free_tier_status).toBeDefined();
      // Live = open+started+active+in_progress (mock count chain returns 7),
      // with a per-status breakdown and no invented database size.
      expect(body.counts.live_loops).toBe(7);
      expect(body.counts.active_loops).toBe(7);
      expect(body.counts.loops_by_status).toEqual({
        open: 7,
        started: 7,
        active: 7,
        in_progress: 7,
      });
      expect(body.database.size_mb).toBeNull();
      expect(body.database.estimated_size_mb).toBeUndefined();
      expect(body.free_tier_status.realtime).not.toContain("polling");
    });

    it("returns 503 when admin secret is missing on server", async () => {
      const origAdmin = process.env.ADMIN_STATS_SECRET;
      const origCron = process.env.CLEANUP_CRON_SECRET;
      delete process.env.ADMIN_STATS_SECRET;
      delete process.env.CLEANUP_CRON_SECRET;

      const { GET } = await import("@/app/api/admin/stats/route");
      const req = new NextRequest("http://localhost/api/admin/stats", {
        headers: { authorization: "Bearer some_token" },
      });

      const res = await GET(req);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error).toBe("Service unavailable");

      process.env.ADMIN_STATS_SECRET = origAdmin;
      process.env.CLEANUP_CRON_SECRET = origCron;
    });
  });

  describe("POST /api/admin/sync-whitelist", () => {
    it("rejects GET request with 405 Method Not Allowed", async () => {
      const { GET } = await import("@/app/api/admin/sync-whitelist/route");
      const res = await GET();
      expect(res.status).toBe(405);
    });

    it("rejects POST with 401 on unauthorized token", async () => {
      process.env.CRON_SECRET = "test-valid_cron_secret_123456";
      const { POST } = await import("@/app/api/admin/sync-whitelist/route");
      const req = new NextRequest("http://localhost/api/admin/sync-whitelist", {
        method: "POST",
        headers: { authorization: "Bearer invalid_secret_1234" },
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it("executes sync and returns 200 on authorized POST", async () => {
      const secret = "test-valid_cron_secret_123456";
      process.env.CRON_SECRET = secret;
      const { POST } = await import("@/app/api/admin/sync-whitelist/route");
      const req = new NextRequest("http://localhost/api/admin/sync-whitelist", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
      });

      const res = await POST(req);
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.count).toBe(1);
    });

    it("fails closed (503) with the service-role key when CRON_SECRET is unset", async () => {
      delete process.env.CRON_SECRET;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      const { POST } = await import("@/app/api/admin/sync-whitelist/route");
      const req = new NextRequest("http://localhost/api/admin/sync-whitelist", {
        method: "POST",
        headers: { authorization: "Bearer mock_service_key" },
      });

      const res = await POST(req);
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("Service unavailable");
    });

    it("rejects the service-role key when CRON_SECRET is configured", async () => {
      process.env.CRON_SECRET = "test-valid_cron_secret_123456";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      const { POST } = await import("@/app/api/admin/sync-whitelist/route");
      const req = new NextRequest("http://localhost/api/admin/sync-whitelist", {
        method: "POST",
        headers: { authorization: "Bearer mock_service_key" },
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    });
  });

  describe("POST /api/cleanup", () => {
    it("rejects GET request with 405 Method Not Allowed", async () => {
      const { GET } = await import("@/app/api/cleanup/route");
      const res = await GET();
      expect(res.status).toBe(405);
    });

    it("returns 503 when no maintenance bearer is configured", async () => {
      const origCron = process.env.CLEANUP_CRON_SECRET;
      const origService = process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.CLEANUP_CRON_SECRET;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;

      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer any_token" },
      });

      const res = await POST(req);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error).toBe("Service unavailable");

      process.env.CLEANUP_CRON_SECRET = origCron;
      process.env.SUPABASE_SERVICE_ROLE_KEY = origService;
    });

    it("fails closed (503) with the service-role key when no dedicated secret is set", async () => {
      delete process.env.CLEANUP_CRON_SECRET;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer mock_service_key" },
      });

      const res = await POST(req);
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.error).toBe("Service unavailable");
    });

    it("returns 401 on unauthorized request", async () => {
      process.env.CLEANUP_CRON_SECRET = "test-valid_cleanup_secret_123";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer wrong_secret_12345" },
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it("returns 500 when cleanup RPC encounters an error", async () => {
      const secret = "test-valid_cleanup_secret_123";
      process.env.CLEANUP_CRON_SECRET = secret;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const { createClient } = await import("@supabase/supabase-js");
      const outboxChain: any = {
        select: vi.fn(() => outboxChain),
        in: vi.fn(() => outboxChain),
        lt: vi.fn(() => outboxChain),
        order: vi.fn(() => outboxChain),
        limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
      };
      vi.mocked(createClient).mockReturnValueOnce({
        rpc: vi.fn((fnName: string) => {
          if (fnName === "cleanup_old_rides") {
            return Promise.resolve({ error: { message: "RPC timeout" } });
          }
          return Promise.resolve({ error: null });
        }),
        from: vi.fn(() => outboxChain),
      } as any);

      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
      });

      const res = await POST(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("Cleanup failed");
    });

    it("triggers database cleanup functions and returns 200", async () => {
      const secret = "test-valid_cleanup_secret_123";
      process.env.CLEANUP_CRON_SECRET = secret;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const rpcSpy = vi.fn(() => Promise.resolve({ error: null }));
      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockReturnValueOnce({
        rpc: rpcSpy,
        from: vi.fn(() => {
          const chain: any = {
            delete: vi.fn(() => ({ lt: vi.fn(() => Promise.resolve({ error: null })) })),
            select: vi.fn(() => chain),
            in: vi.fn(() => chain),
            lt: vi.fn(() => chain),
            order: vi.fn(() => chain),
            limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
          };
          return chain;
        }),
      } as any);

      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
      });

      const res = await POST(req);
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.message).toContain("whitelist synced (revocations applied) successfully");
      // Whitelist revocation rides the scheduled cleanup caller.
      const { syncWhitelistToDatabase } = await import("@/lib/syncWhitelist");
      expect(syncWhitelistToDatabase).toHaveBeenCalled();
      expect(body.whitelist).toEqual({ synced: 1, revoked: 0, banned: 0, unbanned: 0 });
      // The fallback must actually expire/purge, like pg_cron does.
      expect(rpcSpy).toHaveBeenCalledWith("expire_old_loops");
      expect(rpcSpy).toHaveBeenCalledWith("purge_old_data");
      expect(rpcSpy).toHaveBeenCalledWith("cleanup_old_rides");
      expect(rpcSpy).toHaveBeenCalledWith("cleanup_unconfirmed_users");
      // Report retention purge rides the same caller (20261132).
      expect(rpcSpy).toHaveBeenCalledWith("purge_old_reports");
      expect(rpcSpy).toHaveBeenCalledWith("expire_waitlist_offers");
      expect(rpcSpy).toHaveBeenCalledWith("purge_trust_data");
    });

    it("rejects the service-role key even when CLEANUP_CRON_SECRET is configured", async () => {
      process.env.CLEANUP_CRON_SECRET = "test-valid_cleanup_secret_123";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";

      const { POST } = await import("@/app/api/cleanup/route");
      const req = new NextRequest("http://localhost/api/cleanup", {
        method: "POST",
        headers: { authorization: "Bearer mock_service_key" },
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    });
  });

  describe("POST /api/auth/validate-email", () => {
    it("rejects invalid or missing email format with 400", async () => {
      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "notanemail" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.allowed).toBe(false);
    });

    it("rejects non-string email with 400 (not 500)", async () => {
      const { POST } = await import("@/app/api/auth/validate-email/route");
      for (const email of [123, null, { a: 1 }, ["a@vitapstudent.ac.in"]]) {
        const req = new NextRequest("http://localhost/api/auth/validate-email", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        const res = await POST(req);
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.allowed).toBe(false);
      }
    });

    it("rejects plus-addressing emails with 400", async () => {
      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "student+alias@vitapstudent.ac.in" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.allowed).toBe(false);
      expect(body.reason).toContain("Plus-addressing");
    });

    it("allows valid institutional student email", async () => {
      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "sanjay.kamal2023@vitapstudent.ac.in" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.allowed).toBe(true);
    });

    it("denies an external login that is not whitelisted (revocation cuts existing accounts)", async () => {
      // Self-contained env: without the service key the route fails
      // closed with 503, so this must not rely on an earlier test (or
      // another file in the same worker) having set it.
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "existinguser@gmail.com", isLogin: true }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.allowed).toBe(false);
    });

    it("returns 429 when rate limit is exceeded", async () => {
      const { checkRateLimit } = await import("@/lib/rateLimit");
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        allowed: false,
        count: 10,
        remaining: 0,
        resetInSeconds: 300,
        resetAt: Date.now() + 300000,
      });

      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "student@vitapstudent.ac.in" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.allowed).toBe(false);
      expect(body.retryAfter).toBe(300);
    });

    it("rejects non-institutional emails not in whitelist with 403", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "stranger@gmail.com", isLogin: false }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.allowed).toBe(false);
      expect(body.reason).toContain("institutional email");
    });

    it("allows external email whitelisted in database table", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockReturnValueOnce({
        from: vi.fn(() => ({
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(() => Promise.resolve({ data: { email: "guest@external.org" }, error: null })),
            })),
          })),
        })),
      } as any);

      const { POST } = await import("@/app/api/auth/validate-email/route");
      const req = new NextRequest("http://localhost/api/auth/validate-email", {
        method: "POST",
        body: JSON.stringify({ email: "guest@external.org", isLogin: false }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.allowed).toBe(true);
      expect(body.type).toBe("whitelisted_db");
    });
  });

  describe("POST /api/account/delete", () => {
    it("returns 401 when Authorization Bearer token is missing", async () => {
      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it("returns 500 when required environment variables are missing", async () => {
      const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer some_token" },
      });

      const res = await POST(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toContain("Server configuration error");

      process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
    });

    it("returns 401 when token verification fails with invalid token", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer invalid_unauthorized_token" },
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Unauthorized");
    });

    it("handles hosted active loops by cancelling and notifying passengers", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const updateSpy = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));
      const insertSpy = vi.fn(() => Promise.resolve({ error: null }));
      const deleteSpy = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "host_user_1", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: {
              deleteUser: vi.fn(() => Promise.resolve({ error: null })),
            },
          },
          from: vi.fn((table: string) => {
            if (table === "loops") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => Promise.resolve({
                    data: [{ id: "loop_active_1", status: "active" }],
                  })),
                })),
                update: updateSpy,
                delete: deleteSpy,
              };
            }
            if (table === "loop_members") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => ({
                    neq: vi.fn(() => Promise.resolve({ data: [{ user_id: "passenger_2" }] })),
                  })),
                })),
                delete: deleteSpy,
              };
            }
            if (table === "messages") {
              return {
                insert: insertSpy,
                select: vi.fn(emptyReactionsSelect),
                update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              };
            }
            return {
              delete: deleteSpy,
            };
          }),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith({ status: "cancelled", creator_id: null });
      expect(insertSpy).toHaveBeenCalled();
      // Passenger notice is inserted BEFORE the ride is cancelled/detached.
      expect(insertSpy.mock.invocationCallOrder[0]).toBeLessThan(
        updateSpy.mock.invocationCallOrder[0]
      );
    });

    it("never hard-deletes hosted rides: solo rides are cancelled and detached", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const loopUpdateSpy = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));
      const loopDeleteSpy = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "solo_host", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: {
              deleteUser: vi.fn(() => Promise.resolve({ error: null })),
            },
          },
          from: vi.fn((table: string) => {
            if (table === "loops") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => Promise.resolve({
                    data: [{ id: "solo_loop_1", status: "open" }],
                  })),
                })),
                update: loopUpdateSpy,
                delete: loopDeleteSpy,
              };
            }
            if (table === "loop_members") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => ({
                    neq: vi.fn(() => Promise.resolve({ data: [] })),
                  })),
                })),
                delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              };
            }
            return {
              delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              select: vi.fn(emptyReactionsSelect),
              update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
            };
          }),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(loopUpdateSpy).toHaveBeenCalledWith({ status: "cancelled", creator_id: null });
      expect(loopDeleteSpy).not.toHaveBeenCalled();
    });

    it("fails closed: a hosted-loops read error aborts before deleting anything", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const profileDeleteSpy = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));
      const authDeleteSpy = vi.fn(() => Promise.resolve({ error: null }));

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "abort_user", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: { deleteUser: authDeleteSpy },
          },
          from: vi.fn((table: string) => {
            if (table === "loops") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => Promise.resolve({ data: null, error: { message: "connection reset" } })),
                })),
              };
            }
            if (table === "profiles") {
              return { delete: profileDeleteSpy };
            }
            return {
              delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
            };
          }),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("Unable to delete the account right now. Please try again later.");
      expect(profileDeleteSpy).not.toHaveBeenCalled();
      expect(authDeleteSpy).not.toHaveBeenCalled();
    });

    it("treats an already-deleted auth user (404) as success so retries are safe", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "retry_user", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: {
              deleteUser: vi.fn(() => Promise.resolve({
                error: { message: "User not found", status: 404 },
              })),
            },
          },
          from: vi.fn(() => ({
            select: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ data: [] })),
              ...emptyReactionsSelect(),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ error: null })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ error: null })),
            })),
          })),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
    });

    it("returns 500 when admin profiles delete fails", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "profile_fail_user", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: {
              deleteUser: vi.fn(() => Promise.resolve({ error: null })),
            },
          },
          from: vi.fn((table: string) => ({
            select: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ data: [] })),
              ...emptyReactionsSelect(),
            })),
            update: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ error: null })),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => {
                if (table === "profiles") {
                  return Promise.resolve({ error: { message: "Profile deletion cascade failed" } });
                }
                return Promise.resolve({ error: null });
              }),
            })),
          })),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("Unable to delete the account right now. Please try again later.");
    });

    it("returns 500 when admin deleteUser fails", async () => {

      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "user_to_fail", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: {
            admin: {
              deleteUser: vi.fn(() => Promise.resolve({ error: { message: "Auth service error" } })),
            },
          },
          from: vi.fn(() => ({
            select: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ data: [] })),
              ...emptyReactionsSelect(),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ error: null })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ error: null })),
            })),
          })),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("Unable to delete the account right now. Please try again later.");
    });

    it("deletes user and cascades cleanups when authorized", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
    });

    it("requires typed DELETE confirmation server-side", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { POST } = await import("@/app/api/account/delete/route");
      const req = new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      const res = await POST(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe("confirmation_required");
    });

    it("requires re-auth when the sign-in is not recent (stolen session)", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() =>
                Promise.resolve({
                  data: {
                    user: {
                      id: "stale_user",
                      email: "user@vitapstudent.ac.in",
                      last_sign_in_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
                    },
                  },
                  error: null,
                })
              ),
              signInWithPassword: vi.fn(() =>
                Promise.resolve({ data: { user: null }, error: { message: "Invalid login credentials" } })
              ),
            },
          };
        }
        return createDefaultMockClient();
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");

      // No password -> reauth_required, nothing deleted.
      const noPassword = await POST(
        new NextRequest("http://localhost/api/account/delete", {
          method: "POST",
          headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: "DELETE" }),
        })
      );
      expect(noPassword.status).toBe(403);
      expect((await noPassword.json()).code).toBe("reauth_required");

      // Wrong password -> reauth_failed.
      const wrongPassword = await POST(
        new NextRequest("http://localhost/api/account/delete", {
          method: "POST",
          headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: "DELETE", password: "wrong-password" }),
        })
      );
      expect(wrongPassword.status).toBe(403);
      expect((await wrongPassword.json()).code).toBe("reauth_failed");
    });

    it("accepts a verified password when the sign-in is not recent", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() =>
                Promise.resolve({
                  data: {
                    user: {
                      id: "stale_user",
                      email: "user@vitapstudent.ac.in",
                      last_sign_in_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
                    },
                  },
                  error: null,
                })
              ),
              signInWithPassword: vi.fn(() =>
                Promise.resolve({ data: { user: { id: "stale_user" } }, error: null })
              ),
            },
          };
        }
        return createDefaultMockClient();
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const res = await POST(
        new NextRequest("http://localhost/api/account/delete", {
          method: "POST",
          headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: "DELETE", password: "correct-password" }),
        })
      );
      expect(res.status).toBe(200);
    });

    it("deletes avatar objects via the Storage API and scrubs reactions containing the user id", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const removeSpy = vi.fn(() => Promise.resolve({ data: [], error: null }));
      const listSpy = vi.fn((prefix: string) =>
        Promise.resolve({
          data:
            prefix === ""
              ? [
                  { name: "del_user-111.webp", id: "o1" },
                  { name: "del_user-222.webp", id: "o2" },
                  { name: "someone_else-333.webp", id: "o3" },
                ]
              : [{ name: "legacy.webp", id: "o4" }],
          error: null,
        })
      );
      const reactionUpdateSpy = vi.fn(() => ({
        eq: vi.fn(() => Promise.resolve({ error: null })),
      }));

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "del_user", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: { admin: { deleteUser: vi.fn(() => Promise.resolve({ error: null })) } },
          from: vi.fn((table: string) => {
            if (table === "messages") {
              return {
                insert: vi.fn(() => Promise.resolve({ error: null })),
                select: vi.fn(() => ({
                  not: vi.fn(() => ({
                    order: vi.fn(() => ({
                      range: vi.fn(() =>
                        Promise.resolve({
                          data: [
                            { id: "m1", reactions: { "👍": ["del_user", "other_1"], "❤️": ["del_user"] } },
                            { id: "m2", reactions: { "👍": ["other_2"] } },
                          ],
                          error: null,
                        })
                      ),
                    })),
                  })),
                })),
                update: reactionUpdateSpy,
              };
            }
            return {
              select: vi.fn(() => ({
                eq: vi.fn(() => Promise.resolve({ data: [] })),
                ...emptyReactionsSelect(),
              })),
              delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
            };
          }),
          rpc: vi.fn(() => Promise.resolve({ error: null })),
          storage: { from: vi.fn(() => ({ list: listSpy, remove: removeSpy })) },
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const res = await POST(
        new NextRequest("http://localhost/api/account/delete", {
          method: "POST",
          headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: "DELETE" }),
        })
      );

      expect(res.status).toBe(200);
      // Only this user's objects (root prefix + legacy folder), never others'.
      expect(removeSpy).toHaveBeenCalledWith([
        "del_user-111.webp",
        "del_user-222.webp",
        "del_user/legacy.webp",
      ]);
      // Reaction scrub: del_user removed, other reactors kept, empty emoji dropped.
      expect(reactionUpdateSpy).toHaveBeenCalledTimes(1);
      expect(reactionUpdateSpy).toHaveBeenCalledWith({ reactions: { "👍": ["other_1"] } });
    });

    it("discloses partial state when a later step fails after hosted rides were cancelled", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock_anon_key";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";

      const { createClient } = await import("@supabase/supabase-js");
      vi.mocked(createClient).mockImplementation(((url: string, key: string) => {
        if (key === "mock_anon_key") {
          return {
            auth: {
              getUser: vi.fn(() => Promise.resolve({ data: { user: { id: "partial_host", email: "user@vitapstudent.ac.in", last_sign_in_at: new Date().toISOString() } }, error: null })),
            },
          };
        }
        return {
          auth: { admin: { deleteUser: vi.fn(() => Promise.resolve({ error: null })) } },
          from: vi.fn((table: string) => {
            if (table === "loops") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => Promise.resolve({ data: [{ id: "loop_p1", status: "open" }] })),
                })),
                update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              };
            }
            if (table === "loop_members") {
              return {
                select: vi.fn(() => ({
                  eq: vi.fn(() => ({
                    neq: vi.fn(() => Promise.resolve({ data: [{ user_id: "passenger_9" }] })),
                  })),
                })),
                delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              };
            }
            if (table === "messages") {
              return {
                insert: vi.fn(() => Promise.resolve({ error: null })),
                select: vi.fn(emptyReactionsSelect),
                update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              };
            }
            return {
              delete: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
              select: vi.fn(emptyReactionsSelect),
              update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
            };
          }),
          // Fail after the hosted ride was already cancelled + noticed.
          rpc: vi.fn(() => Promise.resolve({ error: { message: "scrub failed" } })),
          storage: avatarStorageStub(),
        };
      }) as any);

      const { POST } = await import("@/app/api/account/delete/route");
      const res = await POST(
        new NextRequest("http://localhost/api/account/delete", {
          method: "POST",
          headers: { authorization: "Bearer valid_user_token", "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: "DELETE" }),
        })
      );

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toContain("may already have been cancelled");
    });
  });
});
