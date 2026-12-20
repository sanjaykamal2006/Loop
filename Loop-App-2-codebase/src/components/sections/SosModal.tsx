"use client";

import React, { useState } from "react";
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
import { sanitizeIndianPhoneNumber } from "@/lib/utils";
import { useSosLocation } from "@/lib/hooks/useSosLocation";
import { openWhatsApp } from "@/lib/whatsapp";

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
  const { isDark, cardBg, border, mutedText } = theme;

  const [selectedContactIdx, setSelectedContactIdx] = useState(0);
  const modalRef = useModalA11y(showSosModal, () => setShowSosModal(false));

  // GPS state is owned by useSosLocation: a fresh fix every SOS open,
  // never a leak from a previous session. */
  const { location, isLocating, locError } = useSosLocation(showSosModal);

  // Active targeted emergency contact
  const currentContact = emergencyContacts[selectedContactIdx] || emergencyContacts[0] || null;
  const hasValidContact = Boolean(
    currentContact?.phone && /^[6-9]\d{9}$/.test(sanitizeIndianPhoneNumber(currentContact.phone))
  );

  if (!showSosModal) return null;

  // Resolve the active ride manifest (from selected joined ride, active joined/created loop, or local manifest lease buffer)
  const resolveActiveRideManifest = () => {
    if (selectedLoop && (userJoinedLoops.includes(selectedLoop.id) || userLoops.includes(selectedLoop.id))) {
      return selectedLoop;
    }
    const fromActiveList = activeLoops.find(
      (l) => userJoinedLoops.includes(l.id) || userLoops.includes(l.id)
    );
    if (fromActiveList) return fromActiveList;

    if (typeof window !== "undefined" && session?.user?.id) {
      try {
        const rawLease = localStorage.getItem(`loop_manifest_lease_${session.user.id}`);
        if (rawLease) {
          const parsed = JSON.parse(rawLease);
          if (!parsed.lease_ttl || Date.now() < parsed.lease_ttl) {
            return parsed;
          }
        }
      } catch (err) { logger.error("src/components/sections/SosModal.tsx: swallowed non-fatal error", err); }
    }
    return selectedLoop;
  };

  // Build the standardized emergency dispatch message
  const buildSosMessage = () => {
    const targetLoop = resolveActiveRideManifest();
    const sender = profile.display_name?.trim() || "A student";
    const senderReg = profile.reg_no ? ` (${profile.reg_no})` : "";
    const destination = targetLoop?.destination || "Destination";
    const startPoint = targetLoop?.start_point || "Campus";
    const departureTime = targetLoop?.departure_time 
      ? new Date(targetLoop.departure_time).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
      : "Current Ride";
    const host = targetLoop?.creator?.display_name || "Co-riders";
    const hostReg = targetLoop?.creator?.reg_no ? ` (${targetLoop.creator.reg_no})` : "";

    let text = `[EMERGENCY SOS ALERT] from ${sender}${senderReg}\n`;
    text += `I need immediate help! I am on a LOOP ride:\n`;
    text += `Destination: ${destination}\n`;
    text += `Starting Point: ${startPoint}\n`;
    text += `Departure: ${departureTime}\n`;
    text += `Ride Host: ${host}${hostReg}\n`;

    if (location) {
      text += `My current GPS pin (one-time location, not live tracking): https://maps.google.com/?q=${location.lat},${location.lng}\n`;
      text += `GPS Accuracy: ~${location.accuracy}m\n`;
    } else {
      text += `GPS pin: Unavailable (location permission denied on phone)\n`;
    }

    text += `\nPlease check on me immediately or contact authorities if I do not answer!`;
    return text;
  };

  const handleWhatsAppAlert = () => {
    if (!hasValidContact || !currentContact) {
      toast.error("Please add an emergency contact first");
      setShowSosModal(false);
      setShowEmergencyContactModal(true);
      return;
    }
    triggerHaptic(15);
    const msg = buildSosMessage();
    const cleanPhone = sanitizeIndianPhoneNumber(currentContact.phone);
    openWhatsApp({ phone: cleanPhone, text: msg });
  };
  const handleSmsAlert = () => {
    if (!hasValidContact || !currentContact) {
      toast.error("Please add an emergency contact first");
      setShowSosModal(false);
      setShowEmergencyContactModal(true);
      return;
    }
    triggerHaptic(15);
    const msg = buildSosMessage();
    const cleanPhone = sanitizeIndianPhoneNumber(currentContact.phone);
    const isIOS = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
    const smsUrl = isIOS
      ? `sms:+91${cleanPhone}&body=${encodeURIComponent(msg)}`
      : `sms:+91${cleanPhone}?body=${encodeURIComponent(msg)}`;
    window.location.href = smsUrl;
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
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
                <h2 className="text-lg font-black text-red-500 tracking-tight uppercase">Emergency SOS</h2>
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
            ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-400 font-bold"
            : isLocating
            ? "bg-amber-500/10 border-amber-500/25 text-amber-400 font-bold"
            : "bg-red-500/10 border-red-500/25 text-red-400"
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
            <span className="text-[9px] font-black uppercase tracking-wider bg-emerald-500/20 px-1.5 py-0.5 rounded text-emerald-300">
              Pin
            </span>
          )}
        </div>

        {/* Current GPS Coordinates Detail & 1-Tap Copy */}
        {location && (
          <div className="p-2.5 px-3 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between text-xs">
            <div className="flex flex-col">
              <span className={`text-[9px] font-bold uppercase tracking-wider ${mutedText}`}>Exact Coordinates</span>
              <span className="text-[11px] font-mono font-bold text-white tracking-tight mt-0.5">
                {location.lat.toFixed(5)}° N, {location.lng.toFixed(5)}° E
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
              className="text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 active:scale-95 transition-transform cursor-pointer"
            >
              Copy GPS
            </button>
          </div>
        )}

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
                className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-black transition-all cursor-pointer truncate ${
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
              <p className="text-xs font-mono font-bold text-red-400 mt-0.5">
                +91 {currentContact.phone.length === 10 ? `${currentContact.phone.slice(0, 5)} ${currentContact.phone.slice(5)}` : currentContact.phone}
              </p>
            </div>
            <button
              onClick={() => {
                setShowSosModal(false);
                setShowEmergencyContactModal(true);
              }}
              aria-label="Manage contacts"
              className={`px-2.5 py-1.5 rounded-xl border ${border} ${isDark ? "hover:bg-white/10" : "hover:bg-black/5"} active:scale-90 transition-all cursor-pointer flex items-center gap-1 text-[11px] font-bold`}
            >
              <Edit3 size={12} className={mutedText} />
              <span className={mutedText}>Manage</span>
            </button>
          </div>
        ) : (
          <div className="p-3.5 rounded-2xl border border-dashed border-red-500/40 bg-red-500/5 text-center space-y-1.5">
            <p className="text-xs font-black text-red-400">No emergency contact saved yet</p>
            <p className="text-[10px] text-zinc-400 leading-tight">
              Add at least one trusted contact so SOS can compose a WhatsApp/SMS alert for them.
            </p>
            <button
              onClick={() => {
                setShowSosModal(false);
                setShowEmergencyContactModal(true);
              }}
              className="px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-black uppercase tracking-wider active:scale-95 transition-all cursor-pointer shadow-md shadow-red-600/20"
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
            className="w-full h-12 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-30 disabled:cursor-not-allowed text-white font-black rounded-2xl text-xs uppercase tracking-wider shadow-md shadow-emerald-600/20 active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <Send size={16} strokeWidth={2.5} />
            <span>Alert {currentContact ? currentContact.name : "Contact"} via WhatsApp</span>
          </button>

          {/* 3. SMS Alert & Call Contact in 2-column grid */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleSmsAlert}
              disabled={!hasValidContact}
              className={`h-11 border ${border} ${isDark ? "bg-white/5 hover:bg-white/10 text-white" : "bg-black/5 hover:bg-black/10 text-black"} disabled:opacity-30 disabled:cursor-not-allowed font-bold rounded-2xl text-xs uppercase tracking-wider active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 cursor-pointer`}
            >
              <MessageSquare size={15} />
              <span>SMS Alert</span>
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
            <p className="text-[10px] font-bold text-amber-300 leading-snug">
              Convenience coordination alert for peers and emergency contacts — not an official dispatch or substitute for campus security or police emergency services (112).
            </p>
          </div>

          {/* Honest in-modal explanation note directly under buttons */}
          <p className={`text-[10px] text-center font-bold ${mutedText} pt-1 leading-snug`}>
            Loop only composes the alert — WhatsApp/SMS opens with it ready and you must hit send there. Only the one selected contact ({currentContact ? currentContact.name : "your contact"}) is alerted, with a one-time GPS pin (not live tracking). WhatsApp needs internet; SMS and calls work without data.
          </p>
        </div>
      </div>
    </div>
  );

  // The old GPS-fetch useEffect is now owned by useSosLocation. It guarantees
  // location resets on every SOS open, eliminating the stale-pin hazard.
}
