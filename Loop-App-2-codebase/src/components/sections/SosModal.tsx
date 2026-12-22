"use client";

import React, { useEffect, useState } from "react";
import { logger } from "@/lib/logger";
import { useLoop } from "@/lib/LoopContext";
import {
  ShieldAlert,
  X,
  Phone,
  Send,
  MessageSquare,
  AlertTriangle,
  Edit3,
  CheckCircle2,
  Loader2
} from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import { triggerHaptic } from "@/lib/haptics";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import { sanitizeIndianPhoneNumber } from "@/lib/utils";
import { useSosLocation } from "@/lib/hooks/useSosLocation";
import { LOCATION_BLOCKED_STEPS } from "@/lib/geolocation";
import { openWhatsApp } from "@/lib/whatsapp";
import { fetchLoopRoster } from "@/lib/loopDisplay";
import type { Loop } from "@/lib/types";

/**
 * Ride window for SOS claims: from 2 hours before departure (heading to
 * pickup / boarding) until 5 hours after departure (the ride's expires_at
 * horizon). A ride outside this window is never claimed in an SOS, however
 * recently it was viewed or booked.
 */
export const SOS_RIDE_WINDOW_BEFORE_MS = 2 * 60 * 60 * 1000;
export const SOS_RIDE_WINDOW_AFTER_MS = 5 * 60 * 60 * 1000;

export interface SosRideCandidate {
  id: string;
  creator_id?: string | null;
  destination?: string | null;
  start_point?: string | null;
  departure_time?: string | null;
  status?: string | null;
  creator?: { display_name?: string | null; reg_no?: string | null } | null;
}

/** True when `ride` is live/near departure at `nowMs` and not cancelled/ended. */
export function isRideInSosWindow(
  ride: SosRideCandidate | null | undefined,
  nowMs: number
): boolean {
  if (!ride?.departure_time) return false;
  if (ride.status === "cancelled" || ride.status === "ended") return false;
  const depMs = new Date(ride.departure_time).getTime();
  if (!Number.isFinite(depMs)) return false;
  if (nowMs > depMs + SOS_RIDE_WINDOW_AFTER_MS) return false;
  if (nowMs >= depMs - SOS_RIDE_WINDOW_BEFORE_MS) return true;
  // Host already started the ride early: it is live even if the scheduled
  // departure is still more than 2 hours away.
  return ride.status === "started" || ride.status === "in_progress";
}

/**
 * Picks the one ride an SOS may claim: only rides the user is a member of
 * (joined or hosted) AND inside the ride window; among those, the nearest
 * departure. A merely-viewed ride is never eligible. Returns null for a
 * location-only SOS.
 */
export function selectSosRide<T extends SosRideCandidate>(
  candidates: readonly (T | null | undefined)[],
  memberLoopIds: ReadonlySet<string>,
  nowMs: number
): T | null {
  let best: T | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const ride of candidates) {
    if (!ride || !memberLoopIds.has(ride.id)) continue;
    if (!isRideInSosWindow(ride, nowMs)) continue;
    const distance = Math.abs(new Date(ride.departure_time as string).getTime() - nowMs);
    if (distance < bestDistance) {
      best = ride;
      bestDistance = distance;
    }
  }
  return best;
}


export interface SosMessageInput {
  senderName: string;
  senderReg?: string | null;
  ride: SosRideCandidate | null;
  /** Host reg-no resolved from the member roster; falls back to ride.creator. */
  hostReg?: string | null;
  departed: boolean;
  location: { lat: number; lng: number; accuracy: number } | null;
}

/** The exact SOS text handed to WhatsApp/SMS. Host registration is
 * included only when resolved from the roster; a location-only SOS
 * (no active ride) names no host. */
export function composeSosMessage(input: SosMessageInput): string {
  const { ride: targetLoop, location } = input;
  const sender = input.senderName.trim() || "A Loop member";
  const senderReg = input.senderReg ? ` (${input.senderReg})` : "";

  let text = `[EMERGENCY SOS ALERT] from ${sender}${senderReg}\n`;
  if (targetLoop) {
    const destination = targetLoop.destination || "Destination";
    const startPoint = targetLoop.start_point || "Campus";
    const departureTime = targetLoop.departure_time
      ? new Date(targetLoop.departure_time).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
      : "Current Ride";
    const host = targetLoop.creator?.display_name || "Co-riders";
    const hostRegValue = input.hostReg || targetLoop.creator?.reg_no;
    const hostReg = hostRegValue ? ` (${hostRegValue})` : "";

    // Honest tense: before departure the user may not have boarded yet.
    text += input.departed
      ? `I need immediate help! I am on a LOOP ride:\n`
      : `I need immediate help! I have a LOOP ride departing soon (I may not have boarded yet):\n`;
    text += `Destination: ${destination}\n`;
    text += `Starting Point: ${startPoint}\n`;
    text += `Departure: ${departureTime}\n`;
    text += `Ride Host: ${host}${hostReg}\n`;
  } else {
    text += `I need immediate help!\n`;
    text += `No LOOP ride is active for me right now — this alert is location-only.\n`;
  }

  if (location) {
    text += `My current GPS pin (one-time location, not live tracking): https://maps.google.com/?q=${location.lat},${location.lng}\n`;
    text += `GPS Accuracy: ~${location.accuracy}m\n`;
  } else {
    text += `GPS pin: Unavailable (no location fix on this phone)\n`;
  }

  text += `\nPlease check on me immediately or contact authorities if I do not answer!`;
  return text;
}

export default function SosModal() {
  const {
    session,
    showSosModal,
    setShowSosModal,
    setShowEmergencyContactModal,
    emergencyContacts = [],
    selectedLoop,
    activeLoops = [],
    userJoinedLoops = [],
    userLoops = [],
    profile,
    theme,
  } = useLoop();
  const { isDark, cardBg, border, mutedText, modalBackdrop } = theme;

  const [selectedContactIdx, setSelectedContactIdx] = useState(0);
  // Host reg-no from the member roster: feed enrichment carries display
  // fields only, so creator.reg_no is normally absent on the ride object.
  const [hostReg, setHostReg] = useState<{ loopId: string; reg: string } | null>(null);
  const modalRef = useModalA11y(showSosModal, () => setShowSosModal(false));

  // GPS state is owned by useSosLocation: a fresh fix every SOS open,
  // never a leak from a previous session. */
  const { location, isLocating, locError, permissionDenied, retry: retryLocation } =
    useSosLocation(showSosModal);

  // Active targeted emergency contact
  const currentContact = emergencyContacts[selectedContactIdx] || emergencyContacts[0] || null;
  const hasValidContact = Boolean(
    currentContact?.phone && /^[6-9]\d{9}$/.test(sanitizeIndianPhoneNumber(currentContact.phone))
  );

  // Resolve the one ride this SOS may claim: a ride the user is a member
  // of (joined or hosted) AND that is live/near departure, nearest
  // departure first. A merely-viewed selectedLoop is never claimed, and
  // neither is a joined ride hours/days away — those produce a
  // location-only SOS instead of a false "I am on a ride" claim.
  const resolveActiveRideManifest = (): SosRideCandidate | null => {
    const nowMs = Date.now();
    const memberIds = new Set<string>([...userJoinedLoops, ...userLoops]);
    const fromLists = selectSosRide<Loop>(
      [selectedLoop, ...activeLoops],
      memberIds,
      nowMs
    );
    if (fromLists) return fromLists;

    // Offline manifest lease: written only for a member ride (see
    // useEmergencySos), so it is membership evidence from lease time. Use
    // it only when membership lists have not loaded (both empty) and the
    // leased ride is itself inside the SOS window; a loaded list that no
    // longer contains the ride means the user left it.
    if (
      memberIds.size === 0 &&
      typeof window !== "undefined" &&
      session?.user?.id
    ) {
      try {
        const rawLease = localStorage.getItem(`loop_manifest_lease_${session.user.id}`);
        if (rawLease) {
          const parsed = JSON.parse(rawLease) as SosRideCandidate & { lease_ttl?: number };
          if (
            (!parsed.lease_ttl || nowMs < parsed.lease_ttl) &&
            isRideInSosWindow(parsed, nowMs)
          ) {
            return parsed;
          }
        }
      } catch (err) { logger.error("src/components/sections/SosModal.tsx: swallowed non-fatal error", err); }
    }
    return null;
  };

  const sosRide = resolveActiveRideManifest();
  const sosRideDeparted = Boolean(
    sosRide?.departure_time &&
      (Date.now() >= new Date(sosRide.departure_time).getTime() ||
        sosRide.status === "started" ||
        sosRide.status === "in_progress")
  );

  const sosLoopId = sosRide?.id;
  const sosCreatorId = sosRide?.creator_id;
  const sosCreatorReg = sosRide?.creator?.reg_no;
  useEffect(() => {
    if (!showSosModal || !sosLoopId || sosCreatorReg) return;
    let cancelled = false;
    fetchLoopRoster(sosLoopId)
      .then((roster) => {
        if (cancelled || !roster) return;
        const hostRow = sosCreatorId
          ? roster.find((m) => m.user_id === sosCreatorId)
          : undefined;
        const reg = hostRow?.profiles?.reg_no;
        if (reg) setHostReg({ loopId: sosLoopId, reg });
      })
      .catch((err) => logger.warn("SOS host reg-no roster fetch failed:", err));
    return () => {
      cancelled = true;
    };
  }, [showSosModal, sosLoopId, sosCreatorId, sosCreatorReg]);

  if (!showSosModal) return null;

  // Build the standardized emergency message. The host reg-no is
  // fetched from the member roster first when it is not already known;
  // if that lookup fails the message goes without it (copy says so).
  const resolveHostReg = async (): Promise<string | null> => {
    if (!sosRide) return null;
    if (sosRide.creator?.reg_no) return sosRide.creator.reg_no;
    if (hostReg?.loopId === sosRide.id) return hostReg.reg;
    try {
      const roster = await fetchLoopRoster(sosRide.id);
      const hostRow = sosRide.creator_id
        ? roster?.find((m) => m.user_id === sosRide.creator_id)
        : undefined;
      const reg = hostRow?.profiles?.reg_no || null;
      if (reg) setHostReg({ loopId: sosRide.id, reg });
      return reg;
    } catch (err) {
      logger.warn("SOS host reg-no roster fetch failed:", err);
      return null;
    }
  };

  const knownHostReg =
    sosRide?.creator?.reg_no ||
    (sosRide && hostReg?.loopId === sosRide.id ? hostReg.reg : null);
  const composeWith = (reg: string | null): string =>
    composeSosMessage({
      senderName: profile.display_name || "",
      senderReg: profile.reg_no,
      ride: sosRide,
      hostReg: reg,
      departed: sosRideDeparted,
      location,
    });
  // Synchronous when the host reg-no is already known (or no ride is
  // claimed); otherwise fetch the roster first, then compose.
  const buildSosMessage = (): string | Promise<string> =>
    !sosRide || knownHostReg
      ? composeWith(knownHostReg)
      : resolveHostReg().then(composeWith);

  const handleWhatsAppAlert = () => {
    if (!hasValidContact || !currentContact) {
      toast.error("Please add an emergency contact first");
      setShowSosModal(false);
      setShowEmergencyContactModal(true);
      return;
    }
    triggerHaptic(15);
    const cleanPhone = sanitizeIndianPhoneNumber(currentContact.phone);
    const msg = buildSosMessage();
    if (typeof msg === "string") {
      openWhatsApp({ phone: cleanPhone, text: msg });
    } else {
      void msg.then((text) => openWhatsApp({ phone: cleanPhone, text }));
    }
  };
  const handleSmsAlert = () => {
    if (!hasValidContact || !currentContact) {
      toast.error("Please add an emergency contact first");
      setShowSosModal(false);
      setShowEmergencyContactModal(true);
      return;
    }
    triggerHaptic(15);
    const cleanPhone = sanitizeIndianPhoneNumber(currentContact.phone);
    const send = (msg: string) => {
      const isIOS = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
      const smsUrl = isIOS
        ? `sms:+91${cleanPhone}&body=${encodeURIComponent(msg)}`
        : `sms:+91${cleanPhone}?body=${encodeURIComponent(msg)}`;
      window.location.href = smsUrl;
    };
    const msg = buildSosMessage();
    if (typeof msg === "string") send(msg);
    else void msg.then(send);
  };

  const handlePhoneCall = () => {
    if (!hasValidContact || !currentContact) return;
    triggerHaptic(15);
    const cleanPhone = sanitizeIndianPhoneNumber(currentContact.phone);
    window.location.href = `tel:+91${cleanPhone}`;
  };

  const handleCall112 = () => {
    triggerHaptic(25);
    window.location.href = "tel:112";
  };

  return (
    <ModalPortal><div className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${modalBackdrop} animate-fade-in`}>
      <div
        ref={modalRef}
        className={`w-full max-w-sm rounded-[32px] ${cardBg} border-2 border-red-500/40 p-5 sm:p-6 shadow-[0_0_50px_rgba(239,68,68,0.25)] relative overflow-hidden animate-scale-up space-y-4`}
        role="dialog"
        aria-modal="true"
        aria-label="Emergency SOS"
      >
        {/* Top Emergency Beacon Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-red-600 text-white flex items-center justify-center shrink-0 shadow-lg shadow-red-600/40 animate-pulse">
              <ShieldAlert size={26} strokeWidth={2.5} />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h2 className={`text-lg font-black tracking-tight uppercase ${isDark ? "text-red-500" : "text-red-700"}`}>Emergency SOS</h2>
              </div>
              <p className={`text-[11px] font-bold ${mutedText}`}>Compose an SOS message to one contact</p>
            </div>
          </div>
          <button
            onClick={() => {
              triggerHaptic(8);
              setShowSosModal(false);
            }}
            aria-label="Close SOS modal"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} flex items-center justify-center cursor-pointer active:scale-90 transition-transform`}
          >
            <X size={16} />
          </button>
        </div>

        {/* GPS Status Pill */}
        <div className={`p-2.5 px-3 rounded-xl border flex items-center justify-between text-xs ${
          location
            ? `bg-emerald-500/10 border-emerald-500/25 font-bold ${isDark ? "text-emerald-400" : "text-emerald-800"}`
            : isLocating
            ? `bg-amber-500/10 border-amber-500/25 font-bold ${isDark ? "text-amber-400" : "text-amber-800"}`
            : `bg-red-500/10 border-red-500/25 ${isDark ? "text-red-400" : "text-red-700"}`
        }`}>
          <div className="flex items-center gap-2">
            {isLocating ? (
              <Loader2 size={14} className="animate-spin text-amber-400" />
            ) : location ? (
              <CheckCircle2 size={14} className="text-emerald-400" />
            ) : (
              <AlertTriangle size={14} className="text-red-400" />
            )}
            <span className="text-[11px] font-bold">
              {isLocating
                ? "Locating your GPS coordinates..."
                : location
                ? `Current GPS pin ready (±${location.accuracy}m) — one-time, not live tracking`
                : locError || "GPS Pinpoint unavailable"}
            </span>
          </div>
          {location && (
            <span className={`text-[9px] font-black uppercase tracking-wider bg-emerald-500/20 px-1.5 py-0.5 rounded ${isDark ? "text-emerald-300" : "text-emerald-800"}`}>
              Pin
            </span>
          )}
        </div>

        {/* Blocked location: the browser won't prompt again until the
            site setting changes. Say so, give the steps, and let
            Retry re-ask immediately. SOS still works without a pin. */}
        {permissionDenied && !location && (
          <div
            role="alert"
            className={`p-3 rounded-xl border border-red-500/25 bg-red-500/10 text-[11px] font-medium leading-relaxed ${isDark ? "text-red-200" : "text-red-800"}`}
          >
            <p className="font-black">Location is blocked for Loop</p>
            <ol className="mt-1.5 space-y-1">
              {LOCATION_BLOCKED_STEPS.map((step, i) => (
                <li key={step} className="flex gap-1.5">
                  <span aria-hidden="true" className="shrink-0 font-black">{i + 1}.</span>
                  <span>{step.replace("tap Retry", "tap Try again below")}</span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={retryLocation}
              disabled={isLocating}
              className="mt-2.5 min-h-[44px] px-4 rounded-full bg-[#FFC554] text-black text-xs font-black active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554]"
            >
              {isLocating ? "Asking again…" : "Try location again"}
            </button>
          </div>
        )}

        {/* Current GPS Coordinates Detail & 1-Tap Copy */}
        {location && (
          <div className="p-2.5 px-3 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between text-xs">
            <div className="flex flex-col">
              <span className={`text-[9px] font-bold uppercase tracking-wider ${mutedText}`}>Approximate Coordinates</span>
              <span className={`text-[11px] font-mono font-bold tracking-tight mt-0.5 ${isDark ? "text-white" : "text-stone-900"}`}>
                {Math.abs(location.lat).toFixed(5)}° {location.lat >= 0 ? "N" : "S"}, {Math.abs(location.lng).toFixed(5)}° {location.lng >= 0 ? "E" : "W"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                triggerHaptic(10);
                if (navigator.clipboard) {
                  navigator.clipboard.writeText(`${location.lat},${location.lng}`);
                  toast.success("GPS Coordinates copied to clipboard!");
                }
              }}
              className={`text-[10px] font-black uppercase tracking-wider px-3 min-h-[44px] min-w-[44px] rounded-lg bg-emerald-500/20 ${isDark ? "text-emerald-300" : "text-emerald-800"} border border-emerald-500/30 active:scale-95 transition-transform cursor-pointer`}
            >
              Copy GPS
            </button>
          </div>
        )}

        {/* What the SOS will claim, stated before composing: a member ride
            inside its window, or location-only. Never a viewed/future ride. */}
        <div
          data-testid="sos-ride-disclosure"
          className={`p-2.5 px-3 rounded-xl border text-[11px] font-bold leading-snug ${
            sosRide
              ? "bg-white/5 border-white/10"
              : `bg-amber-500/10 border-amber-500/25 ${isDark ? "text-amber-300" : "text-amber-800"}`
          }`}
        >
          {sosRide
            ? sosRideDeparted
              ? `This SOS will say you are on your LOOP ride to ${sosRide.destination || "your destination"}.`
              : `This SOS will mention your LOOP ride to ${sosRide.destination || "your destination"} departing soon — it will not claim you have boarded yet.`
            : "No active LOOP ride found for you right now — this SOS will be location-only, with no ride details."}
        </div>

        {/* Multiple Contact Selector Tabs if > 1 */}
        {emergencyContacts.length > 1 && (
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-black/20 border border-white/5">
            {emergencyContacts.map((c, i) => (
              <button
                key={c.id || i}
                type="button"
                onClick={() => {
                  triggerHaptic(6);
                  setSelectedContactIdx(i);
                }}
                className={`flex-1 min-h-[44px] px-2 rounded-lg text-xs font-black transition-all cursor-pointer truncate ${
                  selectedContactIdx === i
                    ? "bg-red-600 text-white shadow-xs"
                    : `${isDark ? "text-zinc-400 hover:text-white" : "text-stone-600 hover:text-black"}`
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        {/* Target Emergency Contact Card */}
        {hasValidContact && currentContact ? (
          <div className={`p-3 rounded-2xl border ${border} ${isDark ? "bg-white/5" : "bg-black/[0.03]"} flex items-center justify-between`}>
            <div>
              <p className={`text-[9px] font-black uppercase tracking-wider ${mutedText}`}>Target Contact</p>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-sm font-black tracking-tight">{currentContact.name}</span>
                {currentContact.relation && (
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                    isDark ? "bg-white/10 text-zinc-300" : "bg-black/10 text-stone-700"
                  }`}>
                    {currentContact.relation}
                  </span>
                )}
              </div>
              <p className={`text-xs font-mono font-bold mt-0.5 ${isDark ? "text-red-400" : "text-red-700"}`}>
                +91 {currentContact.phone.length === 10 ? `${currentContact.phone.slice(0, 5)} ${currentContact.phone.slice(5)}` : currentContact.phone}
              </p>
            </div>
            <button
              onClick={() => {
                setShowSosModal(false);
                setShowEmergencyContactModal(true);
              }}
              aria-label="Manage contacts"
              className={`px-3 min-h-[44px] min-w-[44px] rounded-xl border ${border} ${isDark ? "hover:bg-white/10" : "hover:bg-black/5"} active:scale-90 transition-all cursor-pointer flex items-center gap-1 text-[11px] font-bold`}
            >
              <Edit3 size={12} className={mutedText} />
              <span className={mutedText}>Manage</span>
            </button>
          </div>
        ) : (
          <div className="p-3.5 rounded-2xl border border-dashed border-red-500/40 bg-red-500/5 text-center space-y-1.5">
            <p className={`text-xs font-black ${isDark ? "text-red-400" : "text-red-700"}`}>No emergency contact saved yet</p>
            <p className={`text-[10px] leading-tight ${mutedText}`}>
              Add at least one trusted contact so SOS can compose a WhatsApp/SMS alert for them.
            </p>
            <button
              onClick={() => {
                setShowSosModal(false);
                setShowEmergencyContactModal(true);
              }}
              className="px-3.5 min-h-[44px] min-w-[44px] bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-black uppercase tracking-wider active:scale-95 transition-all cursor-pointer shadow-md shadow-red-600/20"
            >
              + Add Contact Now
            </button>
          </div>
        )}

        {/* Action Buttons */}
        <div className="space-y-2 pt-1">
          {/* 1. Primary Action: Call 112 Immediately */}
          <a
            href="tel:112"
            onClick={handleCall112}
            className="w-full h-12 bg-red-600 hover:bg-red-500 text-white font-black rounded-2xl text-xs uppercase tracking-wider shadow-lg shadow-red-600/30 active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer select-none"
          >
            <Phone size={16} strokeWidth={2.5} />
            <span>Call Emergency Services (112)</span>
          </a>

          {/* 2. WhatsApp Alert */}
          <button
            onClick={handleWhatsAppAlert}
            disabled={!hasValidContact}
            className="w-full h-12 bg-emerald-700 hover:bg-emerald-600 disabled:opacity-30 disabled:cursor-not-allowed text-white font-black rounded-2xl text-xs uppercase tracking-wider shadow-md shadow-emerald-600/20 active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <Send size={16} strokeWidth={2.5} />
            <span>Compose WhatsApp SOS to {currentContact ? currentContact.name : "Contact"}</span>
          </button>

          {/* 3. SMS Alert & Call Contact in 2-column grid */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleSmsAlert}
              disabled={!hasValidContact}
              className={`h-11 border ${border} ${isDark ? "bg-white/5 hover:bg-white/10 text-white" : "bg-black/5 hover:bg-black/10 text-black"} disabled:opacity-30 disabled:cursor-not-allowed font-bold rounded-2xl text-xs uppercase tracking-wider active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 cursor-pointer`}
            >
              <MessageSquare size={15} />
              <span>Compose SMS SOS</span>
            </button>

            <button
              onClick={handlePhoneCall}
              disabled={!hasValidContact}
              className={`h-11 border ${border} ${isDark ? "bg-white/5 hover:bg-white/10 text-white" : "bg-black/5 hover:bg-black/10 text-black"} disabled:opacity-30 disabled:cursor-not-allowed font-bold rounded-2xl text-xs uppercase tracking-wider active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 cursor-pointer`}
            >
              <Phone size={15} />
              <span>Call Contact</span>
            </button>
          </div>

          {/* Safety & Liability Notice */}
          <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-center">
            <p className={`text-[10px] font-bold leading-snug ${isDark ? "text-amber-300" : "text-amber-800"}`}>
              Convenience coordination alert for peers and emergency contacts — not an official dispatch or substitute for campus security or police emergency services (112).
            </p>
          </div>

          {/* Honest in-modal explanation note directly under buttons */}
          <p className={`text-[10px] text-center font-bold ${mutedText} pt-1 leading-snug`}>
            Loop only composes the alert — WhatsApp/SMS opens with it ready and you must hit send there. It is addressed to the one selected contact ({currentContact ? currentContact.name : "your contact"}){location ? ", with a one-time GPS pin (not live tracking)" : ", without a GPS pin because no location fix is available"}. WhatsApp needs internet; SMS and calls work without data.
          </p>
        </div>
      </div>
    </div></ModalPortal>
  );

  // The old GPS-fetch useEffect is now owned by useSosLocation. It guarantees
  // location resets on every SOS open, eliminating the stale-pin hazard.
}
