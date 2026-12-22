"use client";

import React, { useState, useEffect } from "react";
import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import { useLoop } from "@/lib/LoopContext";
import { toast } from "@/components/ui/NativeToast";
import { Repeat } from "lucide-react";
import { getLocalTodayStr, buildDepartureDate } from "@/lib/dateFormatter";
import { triggerHaptic, haptic } from "@/lib/haptics";
import { formatLocation } from "@/lib/locationFormatter";
import ReturnTripModal, { PrimaryLoopDetails } from "./ReturnTripModal";
import ModalPortal from "@/components/ui/ModalPortal";
import RouteSelectorCard from "@/components/create/RouteSelectorCard";
import ScheduleSelectorCard from "@/components/create/ScheduleSelectorCard";
import VehiclePreferencesCard from "@/components/create/VehiclePreferencesCard";
import PurposeFareCard, { type PreferredVehicle } from "@/components/create/PurposeFareCard";
import type { Loop } from "@/lib/types";
import {
  ADVANCE_LIMIT_MESSAGE,
  BROADCAST_PII_MESSAGE,
  containsBroadcastPii,
  isDepartureBeyondAdvanceLimit,
  mapDbConstraintError,
} from "@/lib/dbBounds";
import { markNotificationPromptPending } from "@/lib/reminders";
import { notifyRouteAlertPush } from "@/lib/clientPushNotify";
import { isProfileCompleteForRide } from "@/lib/profileCompleteness";
import { findSimilarRides } from "@/lib/loopFeed";

export default function CreateView() {
  const {
    session,
    profile,
    setView,
    setSelectedLoop,
    fetchLoops,
    fetchUserMemberships,
    registerCreatedLoop,
    setShowGenderSelect,
    setPendingAction,
    theme,
    isProfileLoaded,
    profileLoadFailed,
    fetchProfile,
    activeLoops,
    createPrefill,
    setCreatePrefill,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText, modalBackdrop } = theme;

  const [startPoint, setStartPoint] = useState("");
  const [dest, setDest] = useState("");
  const [hour, setHour] = useState("");
  const [minute, setMinute] = useState("");
  const [ampm, setAmpm] = useState<"AM" | "PM">("PM");
  // Set after mount: computing "today" during render differs between
  // server (UTC) and client (local) around midnight and breaks hydration
  // of the date input's min attribute on /create.
  const [todayStr, setTodayStr] = useState("");
  useEffect(() => {
    setTodayStr(getLocalTodayStr());
  }, []);
  const [travelDate, setTravelDate] = useState("");
  const [isReturnTrip, setIsReturnTrip] = useState(false);
  const [createdLoopInfo, setCreatedLoopInfo] = useState<PrimaryLoopDetails | null>(null);
  const [createdLoop, setCreatedLoop] = useState<Loop | null>(null);
  const landInRide = (loop: Loop) => {
    setSelectedLoop(loop);
    setView("ride-details");
  };
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [limit, setLimit] = useState(4);
  const [isFemaleOnly, setIsFemaleOnly] = useState(false);
  const [isDriver, setIsDriver] = useState(false);
  const [vehicleType, setVehicleType] = useState<"scooter" | "bike" | "car">("bike");
  const [purpose, setPurpose] = useState("");
  const [fare, setFare] = useState("");
  const [preferredVehicle, setPreferredVehicle] = useState<PreferredVehicle>(null);
  const [isCreatingLoop, setIsCreatingLoop] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  // Field-level validation: every problem is highlighted in place and
  // the first one is scrolled into view, instead of a lone toast.
  type CreateField = "start" | "dest" | "date" | "time" | "purpose" | "fare";
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CreateField, string>>>({});
  // Similar-ride warning: first submit with a matching live ride shows
  // them and stops; submitting again (same route/time) creates anyway.
  const [similarRides, setSimilarRides] = useState<Loop[]>([]);
  const [similarAckKey, setSimilarAckKey] = useState<string | null>(null);
  const clearFieldError = (field: CreateField) =>
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));

  const isDraftDirty = Boolean(
    startPoint.trim() || dest.trim() || hour || minute || travelDate ||
    purpose.trim() || fare.trim() || preferredVehicle || isFemaleOnly || isDriver
  );

  const discardDraft = () => {
    setShowDiscardConfirm(false);
    setStartPoint(""); setDest(""); setHour(""); setMinute("");
    setTravelDate(""); setPurpose(""); setFare("");
    setPreferredVehicle(null); setIsFemaleOnly(false);
    setIsDriver(false); setIsReturnTrip(false);
    setFieldErrors({});
    setCreatePrefill(null);
    setView("home");
  };

  const handleCancelDraft = () => {
    triggerHaptic(8);
    if (isDraftDirty) setShowDiscardConfirm(true);
    else discardDraft();
  };

  const handleSwapLocations = (e: React.MouseEvent) => {
    e.stopPropagation();
    triggerHaptic(10);
    const temp = startPoint;
    setStartPoint(dest);
    setDest(temp);
  };

  const formatJourneyDate = (dateStr: string) => {
    if (!dateStr) return "Pick a Date";
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
  };

  useEffect(() => {
    if (createPrefill) {
      if (createPrefill.startPoint) setStartPoint(createPrefill.startPoint);
      if (createPrefill.destination) setDest(createPrefill.destination);
      if (createPrefill.travelDate) setTravelDate(createPrefill.travelDate);
      if (createPrefill.isReturn) setIsReturnTrip(true);
      // Prefill hint: map "HH:MM" into the hour/minute/AM-PM pickers
      if (createPrefill.departTime) {
        const parts = createPrefill.departTime.split(":").map(Number);
        if (parts.length >= 2 && parts.every((n) => !isNaN(n))) {
          const [h24, m] = parts;
          if (h24 >= 0 && h24 <= 23 && m >= 0 && m <= 59) {
            setAmpm(h24 >= 12 ? "PM" : "AM");
            setHour(String(h24 % 12 || 12));
            setMinute(String(m).padStart(2, "0"));
          }
        }
      }
    }
  }, [createPrefill]);

  const rawTime24 = React.useMemo(() => {
    if (!hour || !minute) return "";
    let h = parseInt(hour, 10);
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${minute.padStart(2, "0")}`;
  }, [hour, minute, ampm]);

  const hasTime = Boolean(hour && minute);

  const handleTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (!val) {
      setHour("");
      setMinute("");
      return;
    }
    const [hStr, mStr] = val.split(":");
    const h = parseInt(hStr, 10);
    const newAmpm = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    setHour(String(h12).padStart(2, "0"));
    setMinute(mStr.padStart(2, "0"));
    setAmpm(newAmpm);
    triggerHaptic(8);
  };

  // Require a completed profile to submit (only after profile is
  // loaded). Faculty/allowlisted accounts need only a display name, and
  // a failed profile fetch must not loop this gate — submit offers a
  // retry instead (FRESH4 major 10).
  useEffect(() => {
    if (!isProfileLoaded || profileLoadFailed) return;
    if (!isProfileCompleteForRide(profile, session.user.email)) {
      setPendingAction({ type: "create" });
      setShowGenderSelect(true);
    }
  }, [isProfileLoaded, profileLoadFailed, profile, session.user.email, setPendingAction, setShowGenderSelect]);

  const handleToggleFemaleOnly = () => {
    triggerHaptic(8);
    if (!isFemaleOnly && profile.gender !== "female") {
      toast.error("Applicable for female travellers only");
      return;
    }
    setIsFemaleOnly(!isFemaleOnly);
  };

  const createLoop = async () => {
    triggerHaptic(15);
    if (profileLoadFailed) {
      toast.error("Couldn't load your profile. Retrying — tap Create again in a moment.");
      void fetchProfile?.();
      return;
    }
    if (!isProfileCompleteForRide(profile, session.user.email)) {
      setPendingAction({ type: "create" });
      setShowGenderSelect(true);
      return;
    }
    const formattedStart = formatLocation(startPoint);
    const formattedDest = formatLocation(dest);
    const trimmedPurpose = purpose.trim();
    const parsedFare = fare.trim() === "" ? null : Number(fare);

    // Collect every field problem at once, highlight them in place and
    // scroll to the first (topmost) one.
    const errors: Partial<Record<CreateField, string>> = {};
    if (!formattedStart) errors.start = "Starting Point is required";
    if (!formattedDest) errors.dest = "Destination is required";
    if (formattedStart && formattedDest && formattedStart.toLowerCase() === formattedDest.toLowerCase()) {
      errors.dest = "Starting point and destination cannot be the same";
    }
    if (!travelDate) errors.date = "Date of Travel is required";
    if (!hour.trim() || !minute.trim()) errors.time = "Time of Travel is required";
    if (!isReturnTrip && trimmedPurpose.toLowerCase() === "return") {
      errors.purpose = "\"Return\" is reserved for return rides — describe the trip instead";
    }
    // Broadcast fields are visible to every signed-in user (DB CHECK
    // 20261127): no phone numbers or emails in route/purpose.
    if (containsBroadcastPii(formattedStart)) errors.start = BROADCAST_PII_MESSAGE;
    if (containsBroadcastPii(formattedDest)) errors.dest = BROADCAST_PII_MESSAGE;
    if (containsBroadcastPii(trimmedPurpose)) errors.purpose = BROADCAST_PII_MESSAGE;
    if (!isDriver && parsedFare !== null && (!Number.isInteger(parsedFare) || parsedFare < 0 || parsedFare > 20000)) {
      errors.fare = "Fare must be a whole amount between ₹0 and ₹20,000";
    }

    let departure: Date | null = null;
    if (travelDate && hour.trim() && minute.trim()) {
      departure = buildDepartureDate(travelDate, hour, minute, ampm);
      if (travelDate === todayStr && departure.getTime() < Date.now() - 5 * 60 * 1000) {
        errors.time = "Departure time has already passed for today. Please pick a future time or date.";
      } else if (isDepartureBeyondAdvanceLimit(departure)) {
        errors.date = ADVANCE_LIMIT_MESSAGE;
      }
    }

    const fieldOrder: CreateField[] = ["start", "dest", "date", "time", "purpose", "fare"];
    const firstError = fieldOrder.find((f) => errors[f]);
    if (firstError) {
      setFieldErrors(errors);
      toast.error(errors[firstError] as string);
      // Wait a tick so the highlight/error text is in the DOM.
      requestAnimationFrame(() => {
        const el = document.querySelector(`[data-create-field="${firstError}"]`);
        if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "center" });
        el?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
      });
      return;
    }
    setFieldErrors({});

    if (isFemaleOnly && profile.gender !== "female") {
      return toast.error("Applicable for female travellers only");
    }
    if (isCreatingLoop || !departure) return;

    // Similar-ride warning (loaded live rides only — a ride beyond the
    // feed page can still be missed, so this is a nudge, not a block):
    // warn once per route/time/similar-set, then let the host proceed.
    const similar = findSimilarRides(activeLoops ?? [], {
      startPoint: formattedStart,
      destination: formattedDest,
      departureMs: departure.getTime(),
      creatorId: session.user.id,
    });
    const similarKey = [
      formattedStart.toLowerCase(),
      formattedDest.toLowerCase(),
      departure.toISOString(),
      similar.map((l) => l.id).join(","),
    ].join("|");
    if (similar.length > 0 && similarAckKey !== similarKey) {
      setSimilarRides(similar);
      setSimilarAckKey(similarKey);
      toast.info("A similar ride already exists — check below before creating a duplicate.");
      return;
    }
    setSimilarRides([]);
    setIsCreatingLoop(true);

    const expiresAt = new Date(departure);
    expiresAt.setHours(expiresAt.getHours() + 5);

    const finalLimit = isDriver ? (vehicleType === "car" ? limit + 1 : 2) : limit;

    try {
      const { data, error } = await supabase
        .from("loops")
        .insert({
          creator_id: session.user.id,
          start_point: formattedStart,
          destination: formattedDest,
          departure_time: departure.toISOString(),
          participants_limit: finalLimit,
          is_female_only: isFemaleOnly,
          is_driver_offering: isDriver,
          // Driver: their own vehicle. Pooled ride: the vehicle the
          // host wants to share (null = any), so search/filter work.
          vehicle_type: isDriver ? vehicleType : preferredVehicle,
          total_fare: isDriver ? null : parsedFare,
          expires_at: expiresAt.toISOString(),
          status: "open",
          purpose: isReturnTrip ? "return" : trimmedPurpose || null,
        })
        .select()
        .single();

      if (error) {
        logger.error("Create loop error:", error);
        toast.error(mapDbConstraintError(error, "Failed to create loop. Please try again."));
      } else if (data) {
        // Auto-enrolment: the DB trigger usually inserts the creator row
        // first, so a duplicate-key error means "already enrolled". Any
        // other error is real and must not be swallowed behind a
        // member_count of 1 / joined claim.
        const { error: enrolError } = await supabase
          .from("loop_members")
          .insert({ loop_id: data.id, user_id: session.user.id });
        const enrolled = !enrolError || enrolError.code === "23505";
        if (!enrolled) {
          logger.error("Create loop auto-enrol error:", enrolError);
          toast.error(
            "Ride created, but joining it failed — open the ride and tap Join, or check your connection."
          );
        }

        // Immediately persist newly created loop into activeLoops, userLoops, userJoinedLoops & localStorage
        // so turning off internet right after creation still preserves the ride on the Home screen and SOS lease
        const created = {
          ...data,
          creator_id: data.creator_id || session.user.id,
          member_count: enrolled ? 1 : 0,
          creator: {
            display_name: profile.display_name || "You",
            avatar_url: profile.avatar_url,
            is_student_verified: profile.is_student_verified,
          },
        } as Loop;
        registerCreatedLoop?.(created, { joined: enrolled });
        setCreatedLoop(created);

        // Fire-and-forget route-alert dispatch. The server verifies
        // the caller just created this ride and derives matching
        // private alerts itself; the client only names the ride, and
        // the response tells the host nothing about who matched. A
        // failure here must never affect creation.
        notifyRouteAlertPush(data.id, session.access_token);

        // First create (or first join) is when the one-time
        // notification opt-in prompt may show.
        markNotificationPromptPending(session.user.id);

        if (isReturnTrip) {
          toast.success("Return ride created successfully");
          setStartPoint("");
          setDest("");
          setHour("");
          setMinute("");
          setTravelDate("");
          setPurpose(""); setFare(""); setPreferredVehicle(null);
          setIsDriver(false);
          setIsReturnTrip(false);
          setCreatePrefill(null);
          landInRide(created);
          fetchLoops(true);
          fetchUserMemberships(true);
          haptic.success();
        } else {
          haptic.success();
          toast.success(isDriver ? "Ride offer created!" : "Loop created!");
          const primaryInfo: PrimaryLoopDetails = {
            id: data.id,
            startPoint: formattedStart,
            destination: formattedDest,
            travelDate,
            hour,
            minute,
            ampm,
            limit: finalLimit,
            isFemaleOnly,
            isDriver,
            vehicleType: isDriver ? vehicleType : null,
          };
          setCreatedLoopInfo(primaryInfo);
          setShowReturnModal(true);

          setStartPoint("");
          setDest("");
          setHour("");
          setMinute("");
          setTravelDate("");
          setPurpose(""); setFare(""); setPreferredVehicle(null);
          setIsDriver(false);
          setCreatePrefill(null);
          fetchLoops(true);
          fetchUserMemberships(true);
        }
      }
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setIsCreatingLoop(false);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-3.5 pt-1.5 pb-2">
      {/* Return Trip Banner */}
      {isReturnTrip && (
        <div className="flex items-center justify-between px-3.5 py-2.5 rounded-[18px] bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 text-xs font-bold animate-fade-in shadow-sm">
          <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider">
            <Repeat size={12} strokeWidth={2.5} />
            <span>Return Ride (Auto-Reversed Route)</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setIsReturnTrip(false);
              setCreatePrefill(null);
              setStartPoint("");
              setDest("");
            }}
            className="text-[9px] uppercase font-black tracking-wider text-zinc-400 hover:text-white px-2 py-0.5 rounded-full bg-white/5"
          >
            Clear
          </button>
        </div>
      )}

      {/* Route Card (From & To) */}
      <RouteSelectorCard
        startPoint={startPoint}
        setStartPoint={(v) => { setStartPoint(v); clearFieldError("start"); }}
        dest={dest}
        setDest={(v) => { setDest(v); clearFieldError("dest"); }}
        startError={fieldErrors.start}
        destError={fieldErrors.dest}
        onSwap={handleSwapLocations}
        cardBg={cardBg}
        border={border}
        isDark={isDark}
        isPaper={isPaper}
      />

      {/* Schedule Card (Date & Time Side-by-Side) */}
      <ScheduleSelectorCard
        travelDate={travelDate}
        setTravelDate={(v) => { setTravelDate(v); clearFieldError("date"); }}
        dateError={fieldErrors.date}
        timeError={fieldErrors.time}
        todayStr={todayStr}
        formatJourneyDate={formatJourneyDate}
        hasTime={hasTime}
        hour={hour}
        minute={minute}
        ampm={ampm}
        rawTime24={rawTime24}
        onTimeChange={(e) => { handleTimeChange(e); clearFieldError("time"); }}
        cardBg={cardBg}
        border={border}
        isDark={isDark}
        isPaper={isPaper}
      />

      {/* Offering a Ride Toggle Card, Vehicle Pills, Capacity & Female Only */}
      <VehiclePreferencesCard
        isDriver={isDriver}
        setIsDriver={setIsDriver}
        vehicleType={vehicleType}
        setVehicleType={setVehicleType}
        limit={limit}
        setLimit={setLimit}
        isFemaleOnly={isFemaleOnly}
        onToggleFemaleOnly={handleToggleFemaleOnly}
        cardBg={cardBg}
        border={border}
        mutedText={mutedText}
        isDark={isDark}
        isPaper={isPaper}
      />

      {/* Purpose / preferred vehicle / expected fare */}
      <PurposeFareCard
        purpose={purpose}
        setPurpose={(v) => { setPurpose(v); clearFieldError("purpose"); }}
        fare={fare}
        setFare={(v) => { setFare(v); clearFieldError("fare"); }}
        preferredVehicle={preferredVehicle}
        setPreferredVehicle={setPreferredVehicle}
        isDriver={isDriver}
        isReturnTrip={isReturnTrip}
        purposeError={fieldErrors.purpose}
        fareError={fieldErrors.fare}
        cardBg={cardBg}
        border={border}
        mutedText={mutedText}
        isDark={isDark}
        isPaper={isPaper}
      />

      {similarRides.length > 0 && (
        <div
          role="alert"
          data-testid="similar-ride-warning"
          className={`p-3.5 rounded-[20px] space-y-1.5 text-xs font-semibold leading-relaxed ${
            isPaper
              ? "bg-[#FFF3D6] text-[#2A2420] border-2 border-[#2A2420]"
              : isDark
                ? "bg-amber-500/15 text-amber-100 border border-amber-500/40"
                : "bg-amber-100 text-amber-950 border border-amber-700/40"
          }`}
        >
          <p className="font-black uppercase tracking-wider text-[11px]">
            Similar ride already exists
          </p>
          {similarRides.slice(0, 3).map((loop) => (
            <p key={loop.id}>
              {loop.start_point || "Campus"} → {loop.destination} ·{" "}
              {new Date(loop.departure_time).toLocaleString("en-IN", {
                day: "numeric",
                month: "short",
                hour: "numeric",
                minute: "2-digit",
              })}
              {loop.creator?.display_name ? ` · Host: ${loop.creator.display_name}` : ""}
              {typeof loop.member_count === "number" && loop.member_count > 0
                ? ` · ${loop.member_count}/${loop.participants_limit} seats filled`
                : ""}
            </p>
          ))}
          <p>
            Joining that ride keeps everyone in one group. If it doesn&apos;t
            work for you, tap Create anyway below.
          </p>
        </div>
      )}

      {/* Submit Button */}
      <button
        onClick={createLoop}
        disabled={isCreatingLoop}
        className={`w-full h-13 sm:h-14 ${
          isPaper
            ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105"
            : isDark
            ? "bg-[#FFC554] hover:bg-[#FFC554]/90 text-black shadow-lg shadow-[#FFC554]/15"
            : "bg-[#881337] hover:bg-[#700f2b] text-white shadow-lg shadow-[#881337]/20"
        } font-black rounded-[22px] text-xs sm:text-[13px] uppercase tracking-[0.2em] active:scale-[0.98] disabled:opacity-50 transition-all cursor-pointer`}
      >
        {isCreatingLoop
          ? "Creating..."
          : similarRides.length > 0
            ? "Create anyway"
            : isDriver
              ? "Offer Ride"
              : "Create Loop"}
      </button>

      <button
        type="button"
        onClick={handleCancelDraft}
        disabled={isCreatingLoop}
        className={`w-full min-h-[44px] rounded-[22px] border ${border} ${cardBg} text-xs font-black uppercase tracking-wider active:scale-[0.98] disabled:opacity-50 transition-all cursor-pointer ${isDark ? "text-zinc-300" : "text-stone-700"}`}
      >
        Cancel
      </button>

      {showDiscardConfirm && (
        <ModalPortal><div
          className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}
          onKeyDown={(e) => { if (e.key === "Escape") setShowDiscardConfirm(false); }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="discard-draft-title"
            aria-describedby="discard-draft-desc"
            className={`w-full max-w-sm ${cardBg} border ${border} rounded-[28px] p-5 space-y-4 shadow-2xl`}
          >
            <h2 id="discard-draft-title" className="text-sm font-black uppercase tracking-wider">
              Discard this draft?
            </h2>
            <p id="discard-draft-desc" className={`text-xs font-medium leading-relaxed ${mutedText}`}>
              You&apos;ve filled in part of this ride. Discarding clears everything you entered — the ride won&apos;t be created.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setShowDiscardConfirm(false)}
                className={`h-11 rounded-[20px] border ${border} text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer`}
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={discardDraft}
                className="h-11 rounded-[20px] bg-red-500 hover:bg-red-600 text-white text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer"
              >
                Discard draft
              </button>
            </div>
          </div>
        </div></ModalPortal>
      )}

      {/* Return Trip Modal */}
      <ReturnTripModal
        isOpen={showReturnModal}
        onClose={(returnLoop) => {
          setShowReturnModal(false);
          // Land in a ride either way: the return ride if one was
          // created, otherwise the ride just created.
          const target = returnLoop || createdLoop;
          if (target) landInRide(target);
          else setView("home");
        }}
        primaryLoop={createdLoopInfo}
      />
    </div>
  );
}
