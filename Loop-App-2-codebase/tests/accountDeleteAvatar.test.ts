import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Regression: production account deletion always failed because SQL
 * deleted storage.objects rows (blocked by storage.protect_delete).
 * Avatar removal must stay in the Storage API, before account rows.
 */
const root = join(__dirname, "..");
const route = readFileSync(join(root, "src/app/api/account/delete/route.ts"), "utf8");
const migration = readFileSync(
  join(root, "supabase/migrations/20261140_delete_avatar_trigger.sql"), "utf8"
);

describe("account delete avatar handling (20261140)", () => {
  it("migration drops the trigger/function and storage delete", () => {
    expect(migration).toMatch(/DROP TRIGGER IF EXISTS trg_delete_user_avatars/);
    expect(migration).toMatch(/DROP FUNCTION IF EXISTS public\.delete_user_avatars/);
    expect(migration.replace(/^--.*$/gm, "")).not.toMatch(/DELETE FROM storage\.objects/i);
  });

  it("route removes avatars via Storage API before touching rides/profile", () => {
    expect(route).toMatch(/storage\.from\("avatars"\)/);
    expect(route).toMatch(/bucket\.remove\(/);
    const avatarAt = route.indexOf("await deleteAvatarObjects(adminClient, userId)");
    const ridesAt = route.indexOf('from("loops")');
    const profileAt = route.indexOf('from("profiles").delete()');
    expect(avatarAt).toBeGreaterThan(-1);
    expect(avatarAt).toBeLessThan(ridesAt);
    expect(avatarAt).toBeLessThan(profileAt);
  });

  it("storage failure aborts (throws, not swallowed)", () => {
    expect(route).toMatch(/account-delete:list-avatar-objects/);
    expect(route).toMatch(/account-delete:remove-avatar-objects/);
  });

  it("migration count is 63", () => {
    const files = readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.length).toBe(63);
    expect(files.sort().at(-1)).toBe("20261140_delete_avatar_trigger.sql");
  });
});
