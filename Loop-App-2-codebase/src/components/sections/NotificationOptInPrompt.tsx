"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import { useLoop } from "@/lib/LoopContext";
import { toast } from "@/components/ui/NativeToast";
import { triggerHaptic } from "@/lib/haptics";
import {
  isIOS,
  isStandalonePWA,
  requestNotificationPermission,
} from "@/lib/notifications";
import {
  NOTIF_PROMPT_EVENT,
  dismissNotificationPrompt,
  readNotificationPromptState,
  shouldShowNotificationPrompt,
} from "@/lib/reminders";

/**
 * One-time notification opt-in prompt, shown after the student's first
 * join or ride creation (markNotificationPromptPending is called from
 * those success paths). Answering either way dismisses it forever for
 * this account on this device (localStorage); the Profile toggle stays
 * available to change the choice. It is a dismissible banner above the
 * bottom nav, never a blocking modal — the student just joined a ride
 * and lands in its chat.
 */
export default function NotificationOptInPrompt() {
  const { session, theme } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText } = theme;
  const userId = session.user.id;
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    setVisible(shouldShowNotificationPrompt(readNotificationPromptState(userId)));
  }, [userId]);

  useEffect(() => {
    refresh();
    window.addEventListener(NOTIF_PROMPT_EVENT, refresh);
    return () => window.removeEventListener(NOTIF_PROMPT_EVENT, refresh);
  }, [refresh]);

  if (!visible) return null;

  const iosNeedsInstall = isIOS() && !isStandalonePWA();

  const dismiss = () => {
    triggerHaptic(6);
    dismissNotificationPrompt(userId);
    setVisible(false);
  };

  const enable = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await requestNotificationPermission(userId);
      if (res.granted) {
        dismissNotificationPrompt(userId);
        setVisible(false);
        toast.success("Notifications on — we'll ping you about your rides.");
        return;
      }
      if (res.reason === "ios_not_pwa") {
        toast.info(
          "On iPhone, notifications need LOOP on your Home Screen: tap Share, then 'Add to Home Screen', and turn them on from Profile."
        );
        dismiss();
        return;
      }
      if (res.reason === "push_registration_failed") {
        // Permission may be granted but this device could not register
        // for push; don't claim success. Keep the prompt dismissed —
        // Profile's toggle retries registration.
        toast.error(
          "Couldn't register this device for notifications. You can retry from Profile."
        );
        dismiss();
        return;
      }
      // denied / blocked / dismissed the browser prompt: the browser
      // will not let us ask again from here, so stop prompting.
      dismiss();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Turn on notifications"
      data-testid="notif-opt-in-prompt"
      className={`absolute left-4 right-4 bottom-24 z-40 rounded-[20px] p-4 shadow-xl animate-ios-fade ${
        isPaper
          ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420]"
          : `${cardBg} border ${border}`
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`w-10 h-10 rounded-full shrink-0 flex items-center justify-center ${
            isPaper
              ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]"
              : isDark
                ? "bg-[#FFC554]/15 text-[#FFC554]"
                : "bg-[#FFC554]/10 text-[#8A5A00]"
          }`}
        >
          <Bell size={18} strokeWidth={2} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-black tracking-tight">
            Get pinged about your rides?
          </p>
          <p className={`text-xs mt-1 leading-relaxed ${isPaper ? "" : mutedText}`}>
            {iosNeedsInstall
              ? "On iPhone, push notifications only work after adding LOOP to your Home Screen (Share → Add to Home Screen). After that, turn them on from Profile."
              : "Loop can send best-effort pushes when someone joins your ride, if the host cancels or updates your ride, for chat messages (no message text shown), when a ride matches a route alert you set, when a waiting-list seat is held for you, for warnings and report outcomes, and departure reminders about 1 hour and 15 minutes before your ride leaves — reminders only if Loop's reminder scheduler is running, so they are not guaranteed. Nothing else, and you can turn it off anytime in Profile."}
          </p>
          <div className="flex items-center gap-2 mt-3">
            {!iosNeedsInstall && (
              <button
                type="button"
                onClick={enable}
                disabled={busy}
                className={`min-h-[44px] px-4 rounded-full font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer disabled:opacity-50 ${
                  isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
                    : isDark
                      ? "bg-[#FFC554] text-black"
                      : "bg-[#FFC554] text-black"
                }`}
              >
                {busy ? "Turning on…" : "Turn on"}
              </button>
            )}
            <button
              type="button"
              onClick={dismiss}
              className={`min-h-[44px] px-4 rounded-full text-xs font-bold active:scale-95 transition-transform cursor-pointer ${
                isPaper
                  ? "bg-white/60 border border-[#2A2420]/40"
                  : "bg-white/10 hover:bg-white/15"
              }`}
            >
              {iosNeedsInstall ? "Got it" : "Not now"}
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss notification prompt"
          className="min-w-[44px] min-h-[44px] -mt-2 -mr-2 rounded-full flex items-center justify-center text-zinc-400 active:scale-90 transition-transform cursor-pointer shrink-0"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
