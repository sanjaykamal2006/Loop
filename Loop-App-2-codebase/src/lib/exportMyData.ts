import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";

/**
 * Download-my-data: server-verified JSON export of the signed-in
 * user's own rows only (/api/account/export). Lives behind the gear
 * Settings menu on the profile page; the confirmation dialog is the
 * caller's job — this only runs after the user confirms.
 */
export async function downloadMyData(): Promise<void> {
  try {
    const {
      data: { session: currentSession },
    } = await supabase.auth.getSession();
    const token = currentSession?.access_token;
    if (!token) {
      toast.error("Please sign in again to download your data.");
      return;
    }
    const res = await fetch("/api/account/export", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      toast.error(
        res.status === 429
          ? "Too many export requests. Please try again later."
          : "Couldn't prepare your data download. Please try again."
      );
      return;
    }
    const blob = await res.blob();
    const disposition = res.headers.get("content-disposition") ?? "";
    const filename =
      disposition.match(/filename="([^"]+)"/)?.[1] ?? "loop-my-data.json";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Your data download has started.");
  } catch {
    toast.error("Couldn't prepare your data download. Please try again.");
  }
}
