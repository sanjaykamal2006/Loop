import { describe, it, expect, vi } from "vitest";
import { isLeakedPassword } from "@/lib/leakedPassword";

// SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
describe("isLeakedPassword", () => {
  it("true when suffix is in the HIBP range response, sends only prefix", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      expect(url).toBe("https://api.pwnedpasswords.com/range/5BAA6");
      return { ok: true, text: async () => "1E4C9B93F3F0682250B6CF8331B7EE68FD8:12345\nAAAA:1" };
    });
    expect(await isLeakedPassword("password", fetchFn as any)).toBe(true);
  });
  it("false when suffix absent", async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, text: async () => "AAAA:1" }));
    expect(await isLeakedPassword("password", fetchFn as any)).toBe(false);
  });
  it("fail-open on network error / non-ok", async () => {
    expect(await isLeakedPassword("password", (async () => { throw new Error("down"); }) as any)).toBe(false);
    expect(await isLeakedPassword("password", (async () => ({ ok: false, text: async () => "" })) as any)).toBe(false);
  });
});
