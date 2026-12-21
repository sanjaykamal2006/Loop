"use client";

import React, { useEffect, useState } from "react";
import { Ban, Flag } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import {
  BLOCK_HONEST_COPY,
  REPORT_CATEGORIES,
  REPORT_HONEST_COPY,
  REPORT_NOTE_MAX_LENGTH,
  blockUser,
  fetchMyBlockedIds,
  submitUserReport,
  unblockUser,
  type ReportCategory,
} from "@/lib/trust";

/**
 * Report / block actions for another rider, shown in the member
 * profile modal (reached from ride details, passenger list and chat).
 * Copy is deliberately honest: reports enter a best-effort admin
 * review queue with no SLA or promised outcome, and blocking is
 * mutual member-level separation that does not eject anyone from a
 * ride already shared (both sides lose that ride's chat instead).
 */
export default function TrustActions({
  currentUserId,
  targetUserId,
  targetName,
  loopId,
  isDark,
  mutedText,
}: {
  currentUserId: string;
  targetUserId: string;
  targetName: string;
  loopId?: string | null;
  isDark: boolean;
  mutedText: string;
}) {
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [category, setCategory] = useState<ReportCategory | "">("");
  const [note, setNote] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchMyBlockedIds(currentUserId).then((ids) => {
      if (!cancelled) setBlocked(ids.includes(targetUserId));
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, targetUserId]);

  const cardClass = `w-full p-3.5 border rounded-2xl text-left space-y-3 ${
    isDark ? "bg-[#121214] border-[#27272A]" : "bg-zinc-50 border-[#E4E4E7]"
  }`;
  const secondaryBtn = `flex-1 min-h-[44px] py-2.5 rounded-2xl border text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-2 active:scale-95 transition-transform cursor-pointer disabled:opacity-50 ${
    isDark
      ? "bg-white/5 border-white/10 text-zinc-200 hover:bg-white/10"
      : "bg-white border-black/10 text-zinc-800 hover:bg-black/5"
  }`;

  const handleReport = async () => {
    if (!category) {
      toast.error("Pick a reason for the report.");
      return;
    }
    setBusy(true);
    const { error } = await submitUserReport({
      reporterId: currentUserId,
      reportedId: targetUserId,
      category,
      note,
      loopId,
    });
    setBusy(false);
    if (error) {
      toast.error(error);
      return;
    }
    setShowReport(false);
    setCategory("");
    setNote("");
    toast.success("Report sent. It's queued for best-effort manual review — no timeline, action or reply is guaranteed.");
  };

  const handleBlock = async () => {
    setBusy(true);
    const { error } = await blockUser({ blockerId: currentUserId, blockedId: targetUserId });
    setBusy(false);
    if (error) {
      toast.error(error);
      return;
    }
    setBlocked(true);
    setConfirmBlock(false);
    toast.success(
      `Blocked ${targetName}. Neither of you can see or join rides the other is in; if you're already in a ride together, you both lose that chat.`
    );
  };

  const handleUnblock = async () => {
    setBusy(true);
    const { error } = await unblockUser({ blockerId: currentUserId, blockedId: targetUserId });
    setBusy(false);
    if (error) {
      toast.error(error);
      return;
    }
    setBlocked(false);
    toast.success(`Unblocked ${targetName}. Rides they're in can appear for you again.`);
  };

  return (
    <div className={cardClass}>
      <p className={`text-[9px] font-black uppercase tracking-wider ${mutedText}`}>
        Safety
      </p>

      {blocked && (
        <p className="text-xs font-medium leading-relaxed opacity-90" role="status">
          You&apos;ve blocked {targetName}. Neither of you can see or join rides
          the other is in, and your numbers aren&apos;t shared with each other.
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          className={secondaryBtn}
          disabled={busy}
          aria-expanded={showReport}
          onClick={() => {
            setShowReport((v) => !v);
            setConfirmBlock(false);
          }}
        >
          <Flag size={14} strokeWidth={2.5} />
          <span>Report</span>
        </button>
        {blocked ? (
          <button type="button" className={secondaryBtn} disabled={busy} onClick={handleUnblock}>
            <Ban size={14} strokeWidth={2.5} />
            <span>Unblock</span>
          </button>
        ) : (
          <button
            type="button"
            className={secondaryBtn}
            disabled={busy || blocked === null}
            aria-expanded={confirmBlock}
            onClick={() => {
              setConfirmBlock((v) => !v);
              setShowReport(false);
            }}
          >
            <Ban size={14} strokeWidth={2.5} />
            <span>Block</span>
          </button>
        )}
      </div>

      {showReport && (
        <div className="space-y-2.5">
          <label className={`text-[10px] font-black uppercase tracking-wider block ${mutedText}`}>
            Why are you reporting {targetName}?
          </label>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Report reason">
            {REPORT_CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={category === c.id}
                onClick={() => setCategory(c.id)}
                className={`min-h-[36px] px-2.5 py-1.5 rounded-full border text-[11px] font-bold cursor-pointer active:scale-95 transition-transform ${
                  category === c.id
                    ? isDark
                      ? "bg-[#FFC554] border-[#FFC554] text-black"
                      : "bg-[#881337] border-[#881337] text-white"
                    : isDark
                      ? "bg-white/5 border-white/10 text-zinc-200"
                      : "bg-white border-black/10 text-zinc-800"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <textarea
            aria-label="Report note (optional)"
            value={note}
            maxLength={REPORT_NOTE_MAX_LENGTH}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional: what happened? (no phone numbers needed)"
            rows={3}
            className={`w-full rounded-xl border px-3 py-2 text-xs font-medium outline-none resize-none ${
              isDark
                ? "bg-black/40 border-white/10 text-white placeholder:text-zinc-500"
                : "bg-white border-black/10 text-zinc-900 placeholder:text-stone-500"
            }`}
          />
          <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
            {REPORT_HONEST_COPY}
          </p>
          <button
            type="button"
            disabled={busy || !category}
            onClick={handleReport}
            className={`w-full min-h-[44px] py-2.5 rounded-2xl text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50 ${
              isDark ? "bg-[#FFC554] text-black" : "bg-[#881337] text-white"
            }`}
          >
            {busy ? "Sending…" : "Send report"}
          </button>
        </div>
      )}

      {confirmBlock && !blocked && (
        <div className="space-y-2.5">
          <p className="text-xs font-medium leading-relaxed opacity-90">
            Block {targetName}? {BLOCK_HONEST_COPY}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={handleBlock}
            className="w-full min-h-[44px] py-2.5 rounded-2xl bg-red-500 hover:bg-red-600 text-white text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
          >
            {busy ? "Blocking…" : `Block ${targetName}`}
          </button>
        </div>
      )}
    </div>
  );
}
