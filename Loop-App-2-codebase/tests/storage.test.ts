import { describe, it, expect, beforeEach } from "vitest";
import { clearUserStorage, readOwnedCache, readOwnedCacheWithMeta, writeOwnedCache } from "@/lib/storage";

describe("clearUserStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("removes every app-owned cache key", () => {
    localStorage.setItem("loop_profile_user_1", "{}");
    localStorage.setItem("loop_messages_user_1_loop_1", "[]");
    localStorage.setItem("loop_recent_messages_cache_user_1", "{}");
    localStorage.setItem("loop_offline_session", "{}");
    localStorage.setItem("loop_emergency_contacts_user_1", "[]");
    localStorage.setItem("loop_selected_loop", "{}");

    clearUserStorage();

    expect(localStorage.length).toBe(0);
  });

  it("preserves device-level preferences and unrelated keys", () => {
    localStorage.setItem("loop_notifications_enabled", "true");
    localStorage.setItem("loop_notifications_enabled_owner", "user-1");
    localStorage.setItem("sb-abc-auth-token", "session");
    localStorage.setItem("theme", "dark");

    clearUserStorage();

    expect(localStorage.getItem("loop_notifications_enabled")).toBe("true");
    // Owner stamp survives with the flag so the next account on a shared
    // device is not shown as subscribed.
    expect(localStorage.getItem("loop_notifications_enabled_owner")).toBe("user-1");
    expect(localStorage.getItem("sb-abc-auth-token")).toBe("session");
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("never throws when storage is empty", () => {
    expect(() => clearUserStorage()).not.toThrow();
  });
});


describe("owned cache timestamps", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stamps savedAt on write and reads it back", () => {
    const before = Date.now();
    writeOwnedCache("loop_active_loops_cache", [{ id: "a" }], "user-1");
    const entry = readOwnedCacheWithMeta<{ id: string }[]>("loop_active_loops_cache", "user-1");
    expect(entry?.value).toEqual([{ id: "a" }]);
    expect(entry?.savedAt).toBeGreaterThanOrEqual(before);
    expect(readOwnedCache("loop_active_loops_cache", "user-1")).toEqual([{ id: "a" }]);
  });

  it("reports savedAt null for legacy entries and rejects other owners", () => {
    localStorage.setItem(
      "loop_active_loops_cache",
      JSON.stringify({ __owner: "user-1", v: [{ id: "old" }] })
    );
    expect(readOwnedCacheWithMeta("loop_active_loops_cache", "user-1")?.savedAt).toBeNull();
    expect(readOwnedCacheWithMeta("loop_active_loops_cache", "user-2")).toBeNull();
    expect(localStorage.getItem("loop_active_loops_cache")).toBeNull();
  });
});
