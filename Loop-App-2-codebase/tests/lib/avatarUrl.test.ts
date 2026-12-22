import { describe, it, expect, beforeEach, vi } from "vitest";

const storageMocks = vi.hoisted(() => ({
  createSignedUrls: vi.fn(),
  getPublicUrl: vi.fn((path: string) => ({
    data: { publicUrl: `https://mock.supabase.co/storage/v1/object/public/avatars/${path}` },
  })),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    storage: {
      from: vi.fn(() => ({
        createSignedUrls: storageMocks.createSignedUrls,
        getPublicUrl: storageMocks.getPublicUrl,
      })),
    },
  },
}));

import {
  parseAvatarObjectPath,
  isStoredAvatarValue,
  resolveAvatarUrl,
  resolveAvatarUrls,
  safeAvatarRenderUrl,
  invalidateAvatarUrl,
  clearAvatarUrlCache,
  AVATAR_SIGNED_URL_TTL_SECONDS,
} from "@/lib/avatarUrl";

const UID = "11111111-2222-3333-4444-555555555555";
const PATH = `${UID}-1712345678901.webp`;
const LEGACY = `https://mock.supabase.co/storage/v1/object/public/avatars/${PATH}`;

beforeEach(() => {
  vi.clearAllMocks();
  clearAvatarUrlCache();
  storageMocks.createSignedUrls.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({
      path,
      signedUrl: `https://mock.supabase.co/storage/v1/object/sign/avatars/${path}?token=t`,
      error: null,
    })),
    error: null,
  }));
});

describe("parseAvatarObjectPath", () => {
  it("accepts bare paths and legacy public URLs", () => {
    expect(parseAvatarObjectPath(PATH)).toBe(PATH);
    expect(parseAvatarObjectPath(LEGACY)).toBe(PATH);
    expect(parseAvatarObjectPath(`${LEGACY}?v=1`)).toBe(PATH);
    expect(parseAvatarObjectPath(`${UID}/pic.png`)).toBe(`${UID}/pic.png`);
  });

  it("rejects previews, external URLs and empties", () => {
    expect(parseAvatarObjectPath("blob:preview")).toBeNull();
    expect(parseAvatarObjectPath("data:image/png;base64,x")).toBeNull();
    expect(parseAvatarObjectPath("https://example.com/avatar.webp")).toBeNull();
    expect(parseAvatarObjectPath("")).toBeNull();
    expect(parseAvatarObjectPath(null)).toBeNull();
    expect(parseAvatarObjectPath(undefined)).toBeNull();
    expect(isStoredAvatarValue(PATH)).toBe(true);
    expect(isStoredAvatarValue("blob:preview")).toBe(false);
  });
});

describe("resolveAvatarUrl", () => {
  it("signs stored paths and caches the signed URL", async () => {
    const first = await resolveAvatarUrl(PATH);
    expect(first).toContain("/object/sign/avatars/");
    expect(storageMocks.createSignedUrls).toHaveBeenCalledWith(
      [PATH],
      AVATAR_SIGNED_URL_TTL_SECONDS
    );

    const second = await resolveAvatarUrl(LEGACY);
    expect(second).toBe(first);
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(1);
  });

  it("passes previews and external URLs through unsigned", async () => {
    expect(await resolveAvatarUrl("blob:preview")).toBe("blob:preview");
    expect(await resolveAvatarUrl("https://example.com/a.png")).toBe("https://example.com/a.png");
    expect(await resolveAvatarUrl(null)).toBeNull();
    expect(storageMocks.createSignedUrls).not.toHaveBeenCalled();
  });

  it("falls back to the public URL while signing is unavailable (pre-migration)", async () => {
    storageMocks.createSignedUrls.mockResolvedValue({
      data: null,
      error: { message: "row-level security" },
    });
    expect(await resolveAvatarUrl(PATH)).toBe(LEGACY);
  });

  it("re-signs after invalidation (expired/flipped bucket retry)", async () => {
    await resolveAvatarUrl(PATH);
    invalidateAvatarUrl(LEGACY);
    await resolveAvatarUrl(PATH);
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(2);
  });

  it("allowlist rejects scriptable and non-image URLs (CodeQL DOM XSS)", async () => {
    expect(safeAvatarRenderUrl("https://example.com/a.png")).toBe("https://example.com/a.png");
    expect(safeAvatarRenderUrl("blob:https://example.com/id")).toBe("blob:https://example.com/id");
    expect(safeAvatarRenderUrl("data:image/png;base64,abc")).toBe("data:image/png;base64,abc");
    expect(safeAvatarRenderUrl("javascript:alert(1)")).toBeNull();
    expect(safeAvatarRenderUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeAvatarRenderUrl("http://example.com/a.png")).toBeNull();
    expect(safeAvatarRenderUrl("not a url")).toBeNull();
    expect(await resolveAvatarUrl("javascript:alert(1)")).toBeNull();
  });

  it("dedupes concurrent signing for the same path", async () => {
    const [a, b] = await Promise.all([resolveAvatarUrl(PATH), resolveAvatarUrl(LEGACY)]);
    expect(a).toBe(b);
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(1);
  });

  it("coalesces a feed-full of avatars into ONE batched signing request", async () => {
    const paths = Array.from(
      { length: 30 },
      (_, i) => `${UID.slice(0, -2)}${String(i).padStart(2, "0")}-1712345678901.webp`
    );
    const urls = await Promise.all(paths.map((path) => resolveAvatarUrl(path)));
    expect(urls.every((u) => u?.includes("/object/sign/avatars/"))).toBe(true);
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(1);
    expect(storageMocks.createSignedUrls).toHaveBeenCalledWith(
      paths,
      AVATAR_SIGNED_URL_TTL_SECONDS
    );
    // Second render: all cached, zero further signing requests.
    await Promise.all(paths.map((path) => resolveAvatarUrl(path)));
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(1);
  });

  it("resolveAvatarUrls batches and keys results by input value", async () => {
    const other = `${UID}-999.webp`;
    const result = await resolveAvatarUrls([PATH, other, PATH, null, "blob:preview"]);
    expect(result.get(PATH)).toContain("/object/sign/avatars/");
    expect(result.get(other)).toContain("/object/sign/avatars/");
    expect(result.get("blob:preview")).toBe("blob:preview");
    expect(storageMocks.createSignedUrls).toHaveBeenCalledTimes(1);
    expect(storageMocks.createSignedUrls.mock.calls[0][0]).toEqual([PATH, other]);
  });

  it("falls back per-object when one path in the batch fails", async () => {
    const other = `${UID}-999.webp`;
    storageMocks.createSignedUrls.mockImplementation(async (paths: string[]) => ({
      data: paths.map((path) =>
        path === other
          ? { path, signedUrl: null, error: "not displayable" }
          : { path, signedUrl: `https://mock.supabase.co/storage/v1/object/sign/avatars/${path}?token=t`, error: null }
      ),
      error: null,
    }));
    const [good, bad] = await Promise.all([resolveAvatarUrl(PATH), resolveAvatarUrl(other)]);
    expect(good).toContain("/object/sign/avatars/");
    expect(bad).toBe(`https://mock.supabase.co/storage/v1/object/public/avatars/${other}`);
  });
});
