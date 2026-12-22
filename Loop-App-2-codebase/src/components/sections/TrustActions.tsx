"use client";

import React, { useEffect, useState } from "react";
import { Ban, Flag, Undo2 } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import {
  BLOCK_HONEST_COPY,
  REPORT_CATEGORIES,
  REPORT_HONEST_COPY,
  REPORT_NOTE_MAX_LENGTH,
  blockUser,
  dispatchNotificationPushes,
  fetchMyActiveReport,
  fetchMyBlockedIds,
  submitUserReport,
  undoUserReport,
  unblockUser,
  type ReportCategory,
} from "@/lib/trust";

/**
 * Report / block actions for another rider, shown in the member
 * profile modal (reached from ride details, passenger list and chat).
 * Reports are co-rider only (both present at departure), open once the
 * ride has ended or 2 hours after departure (20261136) for 30 days
 * after departure, undoable, and 5 distinct reporters across at least
 * 3 rides issue a warning (at most 2 counted per ride). Blocking is
 * secret: no notification and no oracle to confirm it.
 */
export default function TrustActions({
  currentUserId,
  targetUserId,
  targetName,
  loopId,
  departureTime,
  rideStatus,
  isDark,
  mutedText,
}: {
  currentUserId: string;
  targetUserId: string;
  targetName: string;
  loopId?: string | null;
  departureTime?: string | null;
  /** That ride's status: ended/completed/expired opens reporting early. */
  rideStatus?: string | null;
  isDark: boolean;
  mutedText: string;
}) {
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [category, setCategory] = useState<ReportCategory | "">("");
  const [note, setNote] = useState("");
  const [myReportId, setMyReportId] = useState<string | null>(null);

  const departureMs = departureTime ? new Date(departureTime).getTime() : NaN;
  // DB rule (20261136): reporting opens when the ride has ended/completed/
  // expired, or 2 hours after departure, and closes 30 days after departure.
  const rideFinished = ["ended", "completed", "expired"].includes(rideStatus ?? "");
  const reportWindow: "open" | "too-early" | "closed" | "unknown" = !loopId
    ? "unknown"
    : !Number.isFinite(departureMs)
      ? "unknown"
      : Date.now() > departureMs + 30 * 24 * 60 * 60 * 1000
        ? "closed"
        : rideFinished || Date.now() >= departureMs + 2 * 60 * 60 * 1000
          ? "open"
          : "too-early";

  useEffect(() => {
    let cancelled = false;
    fetchMyBlockedIds(currentUserId).then((ids) => {
      if (!cancelled) setBlocked(ids.includes(targetUserId));
    });
    fetchMyActiveReport(targetUserId, loopId).then((id) => {
      if (!cancelled) setMyReportId(id);
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, targetUserId, loopId]);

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
    const { error, reportId } = await submitUserReport({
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
    if (reportId) setMyReportId(reportId);
    void dispatchNotificationPushes();
    toast.success("Report sent privately. You can undo it from here. If 5 different co-riders report them across at least 3 rides, Loop issues a warning and tells you action was taken.");
  };

  const handleUndoReport = async () => {
    if (!myReportId) return;
    setBusy(true);
    const { error } = await undoUserReport(myReportId);
    setBusy(false);
    if (error) {
      toast.error(error);
      return;
    }
    setMyReportId(null);
    toast.success("Report undone. It no longer counts.");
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
      `Blocked ${targetName}. They aren't notified and can't confirm it was you. Neither of you can see or join rides the other is in.`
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

      {myReportId && (
        <div className="space-y-2" role="status">
          <p className="text-xs font-medium leading-relaxed opacity-90">
            You&apos;ve reported {targetName} for this ride. It&apos;s private.
          </p>
          <button type="button" className={secondaryBtn} disabled={busy} onClick={handleUndoReport}>
            <Undo2 size={14} strokeWidth={2.5} />
            <span>{busy ? "Undoing…" : "Undo report"}</span>
          </button>
        </div>
      )}

      {showReport && !myReportId && reportWindow !== "open" && (
        <p className="text-xs font-medium leading-relaxed opacity-90" role="status">
          {reportWindow === "too-early"
            ? "You can report a co-rider once the ride has ended, or 2 hours after departure — reports are only for people who actually took the ride together."
            : reportWindow === "closed"
              ? "Reports for this ride closed 30 days after departure."
              : "Open this profile from a ride you took together to report a co-rider. Blocking works from anywhere."}
        </p>
      )}

      {showReport && !myReportId && reportWindow === "open" && (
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
                      : "bg-[#FFC554] border-[#8A5A00] text-black"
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
              isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"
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
