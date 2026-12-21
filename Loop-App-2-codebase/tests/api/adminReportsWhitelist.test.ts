import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(),
}));
vi.mock("@/lib/rateLimit", () => ({
  getClientIp: vi.fn(() => "127.0.0.1"),
  checkRateLimit: vi.fn(() =>
    Promise.resolve({ allowed: true, resetInSeconds: 60, resetAt: Date.now() + 60000 })
  ),
  releaseRateLimit: vi.fn(() => Promise.resolve()),
}));

const REPORT_ID = "123e4567-e89b-42d3-a456-426614174000";
const DRIVER_ID = "123e4567-e89b-42d3-a456-426614174001";

function queueClient() {
  const rowsByTable: Record<string, unknown[]> = {
    user_reports: [
      {
        id: REPORT_ID,
        reporter_id: "reporter-1",
        reported_id: "reported-1",
        category: "unsafe",
        note: "drove dangerously",
        loop_id: null,
        created_at: "2026-12-20T00:00:00Z",
        resolved_at: null,
        resolution: null,
      },
    ],
    shared_driver_reports: [],
    shared_trusted_drivers: [
      {
        id: DRIVER_ID,
        driver_name: "Auto Kumar",
        vehicle_type: "auto",
        phone_number: "9876543210",
        added_by: "adder-1",
        created_at: "2026-12-19T00:00:00Z",
      },
    ],
    profiles: [
      { id: "reporter-1", display_name: "Reporter", reg_no: "24MIC0001" },
      { id: "reported-1", display_name: "Reported", reg_no: "24MIC0002" },
      { id: "adder-1", display_name: "Adder", reg_no: null },
    ],
  };
  const rpc = vi.fn((name: string) => {
    if (name === "admin_resolve_user_report")
      return Promise.resolve({ data: true, error: null });
    if (name === "purge_old_reports")
      return Promise.resolve({
        data: { user_reports_deleted: 2, driver_reports_deleted: 1 },
        error: null,
      });
    return Promise.resolve({
      data: { found: true, reports_resolved: 1 },
      error: null,
    });
  });
  const client = {
    from: vi.fn((table: string) => {
      const chain: any = {
        select: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        is: vi.fn(() => chain),
        not: vi.fn(() => chain),
        in: vi.fn(() =>
          Promise.resolve({ data: rowsByTable[table] ?? [], error: null })
        ),
        maybeSingle: vi.fn(() =>
          Promise.resolve({ data: null, error: null })
        ),
        then: (resolve: any) =>
          resolve({ data: rowsByTable[table] ?? [], error: null }),
      };
      return chain;
    }),
    rpc,
  };
  vi.mocked(createClient).mockReturnValue(client as any);
  return { rpc };
}

function req(path: string, token?: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("admin reports queue + whitelist login gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    delete process.env.ADMIN_REPORTS_SECRET;
    delete process.env.ADMIN_STATS_SECRET;
    delete process.env.CLEANUP_CRON_SECRET;
  });

  it("reports queue fails closed without its dedicated secret, even with cron/admin-stats secrets", async () => {
    process.env.CLEANUP_CRON_SECRET = "cleanup-secret-value";
    process.env.ADMIN_STATS_SECRET = "stats-secret-value";
    const { GET } = await import("@/app/api/admin/reports/route");
    expect((await GET(req("/api/admin/reports", "cleanup-secret-value"))).status).toBe(503);
    expect((await GET(req("/api/admin/reports", "stats-secret-value"))).status).toBe(503);
  });

  it("reports queue rejects other secrets and lists the queue for its own", async () => {
    process.env.ADMIN_REPORTS_SECRET = "reports-secret-value";
    process.env.CLEANUP_CRON_SECRET = "cleanup-secret-value";
    queueClient();
    const { GET } = await import("@/app/api/admin/reports/route");
    expect((await GET(req("/api/admin/reports", "cleanup-secret-value"))).status).toBe(401);
    expect((await GET(req("/api/admin/reports"))).status).toBe(401);

    const res = await GET(req("/api/admin/reports", "reports-secret-value"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.user_reports).toHaveLength(1);
    expect(body.hidden_drivers[0].driver_name).toBe("Auto Kumar");
    expect(body.people["reported-1"].reg_no).toBe("24MIC0002");
    expect(body.retention).toContain("90 days");
  });

  it("reports POST validates actions and calls the moderation RPCs", async () => {
    process.env.ADMIN_REPORTS_SECRET = "reports-secret-value";
    const { rpc } = queueClient();
    const { POST } = await import("@/app/api/admin/reports/route");

    expect(
      (await POST(req("/api/admin/reports", "reports-secret-value", { action: "nuke" }))).status
    ).toBe(400);
    expect(
      (
        await POST(
          req("/api/admin/reports", "reports-secret-value", {
            action: "resolve_user_report",
            reportId: "not-a-uuid",
            resolution: "dismissed",
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await POST(
          req("/api/admin/reports", "reports-secret-value", {
            action: "moderate_driver",
            driverId: DRIVER_ID,
            driverAction: "delete_everything",
          })
        )
      ).status
    ).toBe(400);

    const resolved = await POST(
      req("/api/admin/reports", "reports-secret-value", {
        action: "resolve_user_report",
        reportId: REPORT_ID,
        resolution: "actioned",
      })
    );
    expect(resolved.status).toBe(200);
    expect((await resolved.json()).resolved).toBe(true);
    expect(rpc).toHaveBeenCalledWith("admin_resolve_user_report", {
      p_report_id: REPORT_ID,
      p_resolution: "actioned",
    });

    const restored = await POST(
      req("/api/admin/reports", "reports-secret-value", {
        action: "moderate_driver",
        driverId: DRIVER_ID,
        driverAction: "restore",
      })
    );
    expect(restored.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("admin_moderate_driver", {
      p_driver_id: DRIVER_ID,
      p_action: "restore",
    });

    const purged = await POST(
      req("/api/admin/reports", "reports-secret-value", { action: "purge" })
    );
    expect((await purged.json()).purge.user_reports_deleted).toBe(2);
  });

  it("admin stats no longer accepts the cleanup secret (minor 11)", async () => {
    process.env.CLEANUP_CRON_SECRET = "cleanup-secret-value";
    const { GET } = await import("@/app/api/admin/stats/route");
    // No ADMIN_STATS_SECRET: 503 even presenting the cleanup secret.
    expect((await GET(req("/api/admin/stats", "cleanup-secret-value"))).status).toBe(503);
    process.env.ADMIN_STATS_SECRET = "stats-secret-value";
    expect((await GET(req("/api/admin/stats", "cleanup-secret-value"))).status).toBe(401);
  });

  it("validate-email denies a revoked external at login, allows institutional and whitelisted", async () => {
    const { POST } = await import("@/app/api/auth/validate-email/route");
    const post = (email: string, isLogin: boolean) =>
      POST(req("/api/auth/validate-email", undefined, { email, isLogin }));

    // Institutional login never needs the whitelist or the DB.
    vi.mocked(createClient).mockImplementation(() => {
      throw new Error("must not be called for institutional email");
    });
    const student = await post("kid@vitapstudent.ac.in", true);
    expect(student.status).toBe(200);
    expect((await student.json()).allowed).toBe(true);

    // External login, not in allowed_external_emails: denied (was the M11 bypass).
    const lookup = (entry: unknown, error: unknown = null) =>
      vi.mocked(createClient).mockReturnValue({
        from: vi.fn(() => ({
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(() =>
                Promise.resolve({ data: entry, error })
              ),
            })),
          })),
        })),
      } as any);

    lookup(null);
    const revoked = await post("revoked@example.com", true);
    expect(revoked.status).toBe(403);
    expect((await revoked.json()).allowed).toBe(false);

    lookup({ email: "advisor@example.com" });
    const allowed = await post("advisor@example.com", true);
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).allowed).toBe(true);

    // DB check failure fails closed for externals.
    lookup(null, { message: "db down" });
    const failed = await post("advisor@example.com", true);
    expect(failed.status).toBe(503);
    expect((await failed.json()).allowed).toBe(false);
  });
});
