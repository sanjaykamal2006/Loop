import { describe, it, expect, vi, beforeEach } from "vitest";
import { downloadMyData } from "@/lib/exportMyData";

const getSession = vi.fn();
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { getSession: () => getSession() } },
}));
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("@/components/ui/NativeToast", () => ({
  toast: {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  },
}));

describe("downloadMyData (gear Settings)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks to sign in again when there is no session token", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await downloadMyData();
    expect(toastError).toHaveBeenCalledWith(
      "Please sign in again to download your data."
    );
  });

  it("downloads the export file on success", async () => {
    getSession.mockResolvedValue({
      data: { session: { access_token: "tok" } },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        blob: async () => new Blob(["{}"]),
        headers: {
          get: () => 'attachment; filename="loop-my-data.json"',
        },
      }))
    );
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:x"),
      revokeObjectURL: vi.fn(),
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    await downloadMyData();
    expect(click).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith(
      "Your data download has started."
    );
    click.mockRestore();
    vi.unstubAllGlobals();
  });
});
