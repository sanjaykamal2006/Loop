import { describe, it, expect, vi, beforeEach } from "vitest";
import { syncWhitelistToDatabase } from "@/lib/syncWhitelist";
import { createClient } from "@supabase/supabase-js";

// The external whitelist is env-sourced (no personal emails in the bundle).
// vi.hoisted: must run before the module import — the list is captured at init.
vi.hoisted(() => {
  process.env.EXTERNAL_EMAIL_WHITELIST = "ops-admin@example.com";
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(),
}));

interface MockUser {
  id: string;
  email: string;
  banned_until?: string | null;
}

function mockClient({
  revoked = [{ email: "revoked@example.com" }],
  allowed = [{ email: "ops-admin@example.com" }, { email: "founder@example.com" }],
  users = [] as MockUser[],
  upsertError = null as { message: string } | null,
} = {}) {
  const upsertSpy = vi.fn(() => Promise.resolve({ error: upsertError }));
  const deleteChain: any = {
    eq: vi.fn(() => deleteChain),
    not: vi.fn(() => deleteChain),
    select: vi.fn(() => Promise.resolve({ data: revoked, error: null })),
  };
  const selectChain: any = {
    eq: vi.fn(() => selectChain),
    is: vi.fn(() => Promise.resolve({ data: [], error: null })),
    then: (resolve: any) => resolve({ data: allowed, error: null }),
  };
  const updateUserById = vi.fn(() => Promise.resolve({ error: null }));
  const client = {
    from: vi.fn(() => ({
      upsert: upsertSpy,
      delete: vi.fn(() => deleteChain),
      select: vi.fn(() => selectChain),
    })),
    auth: {
      admin: {
        listUsers: vi.fn(() =>
          Promise.resolve({ data: { users }, error: null })
        ),
        updateUserById,
      },
    },
  };
  vi.mocked(createClient).mockReturnValueOnce(client as any);
  return { upsertSpy, deleteChain, updateUserById };
}

describe("syncWhitelistToDatabase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    delete process.env.EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE;
  });

  it("returns failure when environment variables are missing", async () => {
    const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const result = await syncWhitelistToDatabase();
    expect(result.success).toBe(false);
    expect(result.error).toContain("Missing SUPABASE_SERVICE_ROLE_KEY");

    process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  });

  it("syncs via upsert and revokes only previously env-synced rows", async () => {
    const { upsertSpy, deleteChain } = mockClient();
    const result = await syncWhitelistToDatabase();
    expect(result.success).toBe(true);
    expect(result.syncedEmails).toEqual(["ops-admin@example.com"]);
    expect(upsertSpy).toHaveBeenCalled();
    expect(deleteChain.eq).toHaveBeenCalledWith(
      "description",
      "Synced from authConfig.ts"
    );
    expect(deleteChain.not).toHaveBeenCalledWith(
      "email",
      "in",
      expect.stringContaining("ops-admin@example.com")
    );
    expect(result.revokedEmails).toEqual(["revoked@example.com"]);
  });

  it("bans existing external accounts no longer allowed, unbans re-allowed, never touches institutional", async () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    const { updateUserById } = mockClient({
      users: [
        { id: "u-revoked", email: "revoked@example.com" },
        { id: "u-manual-gone", email: "manual-gone@example.com" },
        { id: "u-allowed-banned", email: "founder@example.com", banned_until: future },
        { id: "u-student", email: "kid@vitapstudent.ac.in" },
        { id: "u-faculty", email: "prof@vitap.ac.in", banned_until: future },
        { id: "u-allowed", email: "ops-admin@example.com" },
      ],
    });
    const result = await syncWhitelistToDatabase();
    expect(result.success).toBe(true);
    expect(result.bannedEmails).toEqual([
      "revoked@example.com",
      "manual-gone@example.com",
    ]);
    expect(result.unbannedEmails).toEqual(["founder@example.com"]);
    expect(updateUserById).toHaveBeenCalledWith("u-revoked", {
      ban_duration: "876000h",
    });
    expect(updateUserById).toHaveBeenCalledWith("u-allowed-banned", {
      ban_duration: "none",
    });
    const touched = updateUserById.mock.calls.map((c: any[]) => c[0]);
    expect(touched).not.toContain("u-student");
    expect(touched).not.toContain("u-faculty");
    expect(touched).not.toContain("u-allowed");
  });

  it("handles database upsert errors gracefully", async () => {
    mockClient({ upsertError: { message: "Database connection refused" } });
    const result = await syncWhitelistToDatabase();
    expect(result.success).toBe(false);
    expect(result.error).toBe("Database connection refused");
  });

  it("catches and reports unexpected exceptions", async () => {
    vi.mocked(createClient).mockImplementationOnce(() => {
      throw new Error("Critical crash during client creation");
    });
    const result = await syncWhitelistToDatabase();
    expect(result.success).toBe(false);
    expect(result.error).toContain("Critical crash during client creation");
  });
});

describe("syncWhitelistToDatabase with an empty env list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock_service_key";
    delete process.env.EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE;
  });

  async function loadWithEmptyWhitelist() {
    vi.resetModules();
    delete process.env.EXTERNAL_EMAIL_WHITELIST;
    const mod = await import("@/lib/syncWhitelist");
    const supa = await import("@supabase/supabase-js");
    return { sync: mod.syncWhitelistToDatabase, create: supa.createClient };
  }

  function emptyMock(create: any, syncedRows: { email: string }[]) {
    const deleteChain: any = {
      eq: vi.fn(() => deleteChain),
      not: vi.fn(() => deleteChain),
      select: vi.fn(() =>
        Promise.resolve({ data: syncedRows, error: null })
      ),
    };
    const selectChain: any = {
      eq: vi.fn(() => selectChain),
      is: vi.fn(() => Promise.resolve({ data: [], error: null })),
      then: (resolve: any) =>
        resolve({ data: [{ email: "founder@example.com" }], error: null }),
    };
    const updateUserById = vi.fn(() => Promise.resolve({ error: null }));
    vi.mocked(create).mockReturnValueOnce({
      from: vi.fn(() => ({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        delete: vi.fn(() => deleteChain),
        select: vi.fn(() => selectChain),
      })),
      auth: {
        admin: {
          listUsers: vi.fn(() =>
            Promise.resolve({
              data: {
                users: [
                  { id: "u-synced", email: "synced@example.com" },
                  { id: "u-founder", email: "founder@example.com" },
                ],
              },
              error: null,
            })
          ),
          updateUserById,
        },
      },
    } as any);
    return { deleteChain, updateUserById };
  }

  it("fails loudly and revokes/bans nobody when synced rows exist and no flag is set", async () => {
    const { sync, create } = await loadWithEmptyWhitelist();
    const { deleteChain, updateUserById } = emptyMock(create, [
      { email: "synced@example.com" },
    ]);
    const result = await sync();
    expect(result.success).toBe(false);
    expect(result.error).toContain("ALLOW_EMPTY_REVOKE");
    expect(deleteChain.select).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("revokes all synced rows and bans their accounts when explicitly allowed", async () => {
    const { sync, create } = await loadWithEmptyWhitelist();
    const { deleteChain, updateUserById } = emptyMock(create, [
      { email: "synced@example.com" },
    ]);
    const result = await sync({ allowEmptyRevoke: true });
    expect(result.success).toBe(true);
    expect(result.revokedEmails).toEqual(["synced@example.com"]);
    // No email exclusion filter: every synced row goes.
    expect(deleteChain.not).not.toHaveBeenCalled();
    expect(result.bannedEmails).toEqual(["synced@example.com"]);
    expect(updateUserById).toHaveBeenCalledWith("u-synced", {
      ban_duration: "876000h",
    });
    // Manual founder row survives and its account is untouched.
    expect(updateUserById).not.toHaveBeenCalledWith(
      "u-founder",
      expect.anything()
    );
  });
});
