"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, X } from "lucide-react";
import { useLoop } from "@/lib/LoopContext";
import {
  acknowledgeWarning,
  dispatchNotificationPushes,
  fetchMyNotifications,
  fetchMyTrustStatus,
  fetchMyWarnings,
  markNotificationsRead,
  type TrustStatus,
  type TrustWarning,
  type UserNotification,
} from "@/lib/trust";
import { formatOfferCountdown, offerSecondsLeft } from "@/lib/waitlist";
import { startVisibilityPolling } from "@/lib/polling";

/**
 * Banner re-check cadences (chat-only realtime), split by urgency:
 *  - Notifications (waitlist offers/expiry, report outcomes): one
 *    query every 20s + 0–10s jitter, so a 15-minute held seat
 *    surfaces in-app within 30s worst case; push is the fast path.
 *  - Trust status + warnings: two queries every 2min + 30s jitter —
 *    warning points are not minute-urgent.
 * Both pause while hidden and refresh instantly on return-to-tab /
 * window focus. Mounting (Home/Profile) loads everything at once.
 */
export const TRUST_BANNER_POLL_MS = 20_000;
export const TRUST_BANNER_POLL_JITTER_MS = 10_000;
export const TRUST_BANNER_SLOW_POLL_MS = 120_000;

const NOTIFICATION_COPY: Record<string, string> = {
  warning: "Loop issued you a warning. 3 warning points trigger a warning; repeated warnings may lead to a ban by the owner.",
  report_outcome: "Action was taken on a report you sent. Thank you for reporting.",
  waitlist_offer: "A seat opened on a ride you're waiting for — it's held for you for 15 minutes. Open the ride to claim it.",
  waitlist_expired: "Your 15-minute seat offer expired, so the seat went to the next person waiting.",
  sanction: "Your account is suspended by Loop moderation. You can't create, join, post or add listings while suspended.",
  sanction_lifted: "Your suspension has been lifted. You can use Loop normally again.",
};

/**
 * Warning / suspension / notification banner (20261134). In-app
 * notifications are the reliable channel; push is best-effort via the
 * outbox dispatch kicked off here.
 */
export default function TrustBanner() {
  const { session, theme, setView, setSelectedLoop, activeLoops } = useLoop();
  const { isDark, isPaper, mutedText } = theme;
  const [status, setStatus] = useState<TrustStatus | null>(null);
  const [warnings, setWarnings] = useState<TrustWarning[]>([]);
  const [notifications, setNotifications] = useState<UserNotification[]>([]);
  // Dismissal is keyed to the exact set dismissed: a new offer/warning
  // arriving afterwards must reappear, not stay hidden behind an old tap.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const seenNotificationIdsRef = useRef<Set<string> | null>(null);

  const loadNotifications = useCallback(async () => {
    const n = await fetchMyNotifications(10);
    const unread = n.filter((x) => !x.read_at);
    setNotifications(unread);
    // Kick the push outbox on first load and whenever a notification we
    // have not seen appears — not on every poll (dispatch is rate-limited).
    const seen = seenNotificationIdsRef.current;
    const hasNew = seen === null || unread.some((x) => !seen.has(x.id));
    seenNotificationIdsRef.current = new Set(unread.map((x) => x.id));
    if (hasNew) void dispatchNotificationPushes(session?.access_token);
  }, [session?.access_token]);

  const loadTrust = useCallback(async () => {
    const [s, w] = await Promise.all([fetchMyTrustStatus(), fetchMyWarnings()]);
    setStatus(s);
    setWarnings(w.filter((x) => !x.acknowledged_at));
  }, []);

  // Poll + refetch on return to the tab: a 15-minute waitlist offer must
  // surface in-app even if the student never leaves Home (previously the
  // banner loaded once and offers expired unseen — FRESH4 major 3).
  useEffect(
    () =>
      startVisibilityPolling(() => loadNotifications(), {
        intervalMs: TRUST_BANNER_POLL_MS,
        jitterMs: TRUST_BANNER_POLL_JITTER_MS,
        runImmediately: true,
      }),
    [loadNotifications]
  );
  useEffect(
    () =>
      startVisibilityPolling(() => loadTrust(), {
        intervalMs: TRUST_BANNER_SLOW_POLL_MS,
        runImmediately: true,
      }),
    [loadTrust]
  );

  const liveOffer = notifications.find(
    (n) =>
      n.kind === "waitlist_offer" &&
      offerSecondsLeft(
        typeof n.payload?.offer_expires_at === "string"
          ? n.payload.offer_expires_at
          : null,
        nowMs
      ) > 0
  );

  // 1s tick only while a live offer countdown is on screen.
  const liveOfferId = liveOffer?.id;
  useEffect(() => {
    if (!liveOfferId) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [liveOfferId]);

  const contentKey = [
    ...warnings.map((w) => w.id),
    ...notifications.map((n) => n.id),
    status?.sanctioned ? "sanctioned" : "",
    status && status.active_points > 0 ? `points-${status.active_points}` : "",
  ].join("|");
  if (dismissedKey !== null && dismissedKey === contentKey) return null;
  const hasContent =
    status?.sanctioned ||
    warnings.length > 0 ||
    notifications.length > 0 ||
    (status && status.active_points > 0);
  if (!hasContent) return null;

  const dismissAll = async () => {
    setDismissedKey(contentKey);
    await Promise.all([
      ...warnings.map((w) => acknowledgeWarning(w.id)),
      markNotificationsRead(notifications.map((n) => n.id)),
    ]);
  };

  const openNotificationRide = (n: UserNotification) => {
    if (!n.loop_id) return;
    const loop = activeLoops.find((l) => l.id === n.loop_id);
    if (loop) {
      setSelectedLoop(loop);
      setView("ride-details");
    } else {
      setView("past-loops");
    }
    void markNotificationsRead([n.id]);
  };

  return (
    <div
      role="alert"
      data-testid="trust-banner"
      className={`w-full px-3.5 py-3 rounded-2xl text-left space-y-2 ${
        isPaper
          ? "bg-[#FFF3D6] text-[#2A2420] border-2 border-[#2A2420]"
          : isDark
            ? "bg-amber-500/15 text-amber-100 border border-amber-500/40"
            : "bg-amber-100 text-amber-950 border border-amber-700/40"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider">
          {status?.sanctioned || warnings.length > 0 ? (
            <AlertTriangle size={14} strokeWidth={2.5} />
          ) : (
            <Bell size={14} strokeWidth={2.5} />
          )}
          {status?.sanctioned
            ? "Account suspended"
            : warnings.length > 0
              ? "Warning from Loop"
              : "Loop updates"}
        </p>
        <button
          type="button"
          aria-label="Dismiss and mark read"
          onClick={dismissAll}
          className="min-w-[44px] min-h-[44px] -my-2 -mr-2 rounded-full flex items-center justify-center active:scale-90 transition-transform cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>

      {status?.sanctioned && (
        <p className="text-xs font-semibold leading-relaxed">
          Your account is suspended by Loop moderation. You can still read
          rides and chat history, block or report people, export or delete
          your account — but you can&apos;t create, join, post or add
          listings while suspended.
        </p>
      )}
      {warnings.map((w) => (
        <p key={w.id} className="text-xs font-semibold leading-relaxed">
          You received a warning ({w.points_at_warning} points:{" "}
          {w.source_kinds.join(", ").replaceAll("_", " ")}). Points come from
          reports by 5 different co-riders, host-marked no-shows, and
          cancelling a ride with riders in the last 2 hours. Repeated
          warnings may lead to a ban by the owner.
        </p>
      ))}
      {!status?.sanctioned && warnings.length === 0 && status && status.active_points > 0 && (
        <p className="text-xs font-semibold leading-relaxed">
          You have {status.active_points} warning point
          {status.active_points === 1 ? "" : "s"}. 3 points trigger a warning.
          Points expire after 180 days.
        </p>
      )}
      {notifications
        .filter((n) => n.kind !== "warning" && n.kind !== "sanction")
        .map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => openNotificationRide(n)}
            className="block w-full text-left text-xs font-semibold leading-relaxed underline-offset-2 hover:underline cursor-pointer"
          >
            {n.kind === "waitlist_offer" &&
            typeof n.payload?.offer_expires_at === "string" &&
            offerSecondsLeft(n.payload.offer_expires_at, nowMs) > 0 ? (
              <>
                A seat opened on a ride you&apos;re waiting for — held for you
                for{" "}
                <span data-testid="waitlist-offer-countdown" className="font-black tabular-nums">
                  {formatOfferCountdown(n.payload.offer_expires_at, nowMs)}
                </span>{" "}
                more. Tap to open the ride and claim it.
              </>
            ) : (
              <>
                {NOTIFICATION_COPY[n.kind] || "You have a new Loop update."}
                {n.loop_id ? " Tap to open." : ""}
              </>
            )}
          </button>
        ))}
      <p className={`text-[10px] font-medium ${mutedText}`}>
        Dismissing marks these read. Warnings are shown in-app; push is
        best-effort and there is no email warning.
      </p>
    </div>
  );
}
