"use client";

import React, { useState, useEffect } from "react";
import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import { postChatAnnouncement } from "@/lib/chatMessages";
import {
  notifyRideUpdatePush,
  notifyRouteAlertPush,
} from "@/lib/clientPushNotify";
import { kolkataDateString } from "@/lib/reminders";
import { dispatchNotificationPushes } from "@/lib/trust";
import { COMMON_PLACES, isCommonPlaceLabel, normalizePlaceText } from "@/lib/places";
import { useLoop } from "@/lib/LoopContext";
import { toast } from "@/components/ui/NativeToast";
import { Loop } from "@/lib/types";
import { formatLocation } from "@/lib/locationFormatter";
import { X, MapPin, Edit3 } from "lucide-react";
import { getLocalTodayStr, buildDepartureDate, formatDepartureFull } from "@/lib/dateFormatter";
import { LoopDateTimePicker } from "@/components/loop/LoopDateTimePicker";
import { LoopCapacityPicker } from "@/components/loop/LoopCapacityPicker";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import {
  ADVANCE_LIMIT_MESSAGE,
  broadcastPiiError,
  isDepartureBeyondAdvanceLimit,
  mapDbConstraintError,
} from "@/lib/dbBounds";

interface EditLoopModalProps {
  isOpen: boolean;
  onClose: () => void;
  loop: Loop;
  currentMemberCount: number;
  onUpdated: (updatedLoop: Loop) => void;
}


const OTHER_PLACE = "__other__";

/**
 * Common-place picker + free-text field for one route endpoint, the
 * same contract as ride creation (RouteSelectorCard): picking a place
 * stores its canonical label; "Other" (or typing) keeps free text.
 */
function EditPlaceField({
  label,
  value,
  onChange,
  placeholder,
  bg,
  border,
  mutedText,
  isDark,
  isPaper,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  bg: string;
  border: string;
  mutedText: string;
  isDark: boolean;
  isPaper: boolean;
}) {
  const pickerValue = isCommonPlaceLabel(value)
    ? COMMON_PLACES.find(
        (place) => normalizePlaceText(place.label) === normalizePlaceText(value)
      )?.label ?? OTHER_PLACE
    : value.trim()
      ? OTHER_PLACE
      : "";
  const fieldClass = `w-full h-11 ${bg} border ${border} rounded-[18px] px-4 text-xs font-bold outline-none focus:border-[#FFC554] placeholder:opacity-30 transition-colors`;
  return (
    <div className="space-y-1">
      <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em] ml-1 flex items-center gap-1`}>
        <MapPin size={11} className="text-[#FFC554]" /> {label}
      </label>
      <select
        aria-label={`${label} common places`}
        value={pickerValue}
        onChange={(e) => {
          const picked = e.target.value;
          if (picked === OTHER_PLACE) {
            if (isCommonPlaceLabel(value)) onChange("");
          } else if (picked) {
            onChange(picked);
          }
        }}
        className={`${fieldClass} cursor-pointer ${
          isPaper ? "[&>option]:bg-white" : isDark ? "[&>option]:bg-zinc-900" : "[&>option]:bg-white"
        }`}
      >
        <option value="">Pick a common place…</option>
        {COMMON_PLACES.map((place) => (
          <option key={place.id} value={place.label}>
            {place.label}
          </option>
        ))}
        <option value={OTHER_PLACE}>Other — type your own below</option>
      </select>
      <input
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onChange(formatLocation(value))}
        placeholder={placeholder}
        className={fieldClass}
      />
    </div>
  );
}

export default function EditLoopModal({
  isOpen,
  onClose,
  loop,
  currentMemberCount,
  onUpdated,
}: EditLoopModalProps) {
  const { theme, profile, session } = useLoop();
  const { isDark, isPaper, bg, border, mutedText, modalBackdrop } = theme;

  const [startPoint, setStartPoint] = useState(loop.start_point || "");
  const [dest, setDest] = useState(loop.destination || "");
  const [hour, setHour] = useState("");
  const [minute, setMinute] = useState("");
  const [ampm, setAmpm] = useState<"AM" | "PM">("PM");
  const todayStr = getLocalTodayStr();
  const [travelDate, setTravelDate] = useState("");
  const [limit, setLimit] = useState(loop.participants_limit || 4);
  const [isFemaleOnly, setIsFemaleOnly] = useState(Boolean(loop.is_female_only));
  // Driver vehicles only here; a pooled ride's preferred vehicle
  // (auto/car/...) is preserved untouched on save below.
  const driverVehicle = (v: Loop["vehicle_type"]): "scooter" | "bike" | "car" =>
    v === "scooter" || v === "car" ? v : "bike";
  const [vehicleType, setVehicleType] = useState<"scooter" | "bike" | "car">(driverVehicle(loop.vehicle_type));
  const [isSaving, setIsSaving] = useState(false);
  const modalRef = useModalA11y(isOpen, onClose);

  // Initialize fields when loop or open state changes
  useEffect(() => {
    if (!isOpen || !loop) return;

    setStartPoint(loop.start_point || "");
    setDest(loop.destination || "");
    const initialLimit = loop.is_driver_offering
      ? (loop.vehicle_type === "car" ? Math.max(1, (loop.participants_limit || 4) - 1) : 1)
      : (loop.participants_limit || 4);
    setLimit(initialLimit);
    setIsFemaleOnly(Boolean(loop.is_female_only));
    if (loop.is_driver_offering) setVehicleType(driverVehicle(loop.vehicle_type));

    if (loop.departure_time) {
      const d = new Date(loop.departure_time);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      setTravelDate(`${year}-${month}-${day}`);

      let h = d.getHours();
      const ap: "AM" | "PM" = h >= 12 ? "PM" : "AM";
      h = h % 12;
      if (h === 0) h = 12;
      setHour(h.toString().padStart(2, "0"));
      setMinute(d.getMinutes().toString().padStart(2, "0"));
      setAmpm(ap);
    }
  }, [isOpen, loop]);

  if (!isOpen) return null;

  const minAllowedSeats = Math.max(2, currentMemberCount || 1);
  const minPassengerSeats = Math.max(1, (currentMemberCount || 1) - 1);

  const handleSave = async () => {
    const formattedStart = formatLocation(startPoint);
    const formattedDest = formatLocation(dest);
    if (!formattedStart.trim()) return toast.error("Starting Point is required");
    if (!formattedDest.trim()) return toast.error("Destination is required");
    if (formattedStart.toLowerCase() === formattedDest.toLowerCase()) {
      return toast.error("Pickup and Destination cannot be the same!");
    }
    const piiError = broadcastPiiError([formattedStart, formattedDest]);
    if (piiError) return toast.error(piiError);
    // DB-enforced too (20261127): female-only can't be switched off once
    // other members joined on that basis.
    if (loop.is_female_only && !isFemaleOnly && (currentMemberCount || 1) > 1) {
      return toast.error(
        "Female-only can't be turned off after other members have joined this ride."
      );
    }
    if (!hour.trim() || !minute.trim()) return toast.error("Time of Travel is required");
    if (isSaving) return;

    setIsSaving(true);

    try {
      const departure = buildDepartureDate(travelDate, hour, minute, ampm);

      if (travelDate === todayStr && departure.getTime() < Date.now() - 5 * 60 * 1000) {
        setIsSaving(false);
        return toast.error("Departure time has already passed for today.");
      }
      if (isDepartureBeyondAdvanceLimit(departure)) {
        setIsSaving(false);
        return toast.error(ADVANCE_LIMIT_MESSAGE);
      }

      const expiresAt = new Date(departure);
      expiresAt.setHours(expiresAt.getHours() + 5);

      const finalLimit = loop.is_driver_offering
        ? vehicleType === "car"
          ? limit + 1
          : 2
        : limit;

      // Vehicle/capacity downgrade below current membership would strand
      // joined riders over the limit (e.g. car with 3 passengers switched
      // to bike = 2 total). Block it here; the seat picker alone cannot,
      // because switching vehicle resets the limit.
      if (finalLimit < (currentMemberCount || 1)) {
        setIsSaving(false);
        return toast.error(
          `This ride already has ${currentMemberCount} members — the new vehicle/seat count only fits ${finalLimit}. Remove members first or pick a bigger vehicle.`
        );
      }

      // Track changes for announcement
      const changes: string[] = [];
      if (formattedStart !== (loop.start_point || "").trim()) {
        changes.push(`Pickup: ${formattedStart}`);
      }
      if (formattedDest !== loop.destination.trim()) {
        changes.push(`Destination: ${formattedDest}`);
      }
      const routeChanged =
        formattedStart.toLowerCase() !== (loop.start_point || "").trim().toLowerCase() ||
        formattedDest.toLowerCase() !== loop.destination.trim().toLowerCase();
      if (routeChanged) {
        // The DB resets everyone's phone-sharing consent on a route
        // change (20261127); announce it like the earlier-departure reset.
        changes.push(
          "Phone sharing reset: because the route changed, number sharing is off for everyone — opt in again on the ride page if you still want to share."
        );
      }
      const departureMovedEarlier =
        departure.getTime() < new Date(loop.departure_time).getTime();
      if (departure.toISOString() !== new Date(loop.departure_time).toISOString()) {
        changes.push(`Schedule: ${formatDepartureFull(departure.toISOString())}`);
        if (departureMovedEarlier) {
          // The DB resets everyone's phone-sharing consent when
          // departure moves earlier; members must hear that from the
          // announcement, not discover their number toggle flipped.
          changes.push(
            "Phone sharing reset: because departure moved earlier, number sharing is off for everyone — opt in again on the ride page if you still want to share."
          );
        }
      }
      if (finalLimit !== loop.participants_limit) {
        changes.push(loop.is_driver_offering ? `Passenger Seats: ${limit}` : `Seats: ${finalLimit}`);
      }
      if (isFemaleOnly !== loop.is_female_only) {
        changes.push(isFemaleOnly ? "Mode: Female Only" : "Mode: Open to Everyone");
      }
      if (loop.is_driver_offering && vehicleType !== loop.vehicle_type) {
        changes.push(`Vehicle: ${vehicleType}`);
      }

      const { data: updated, error } = await supabase
        .from("loops")
        .update({
          start_point: formattedStart,
          destination: formattedDest,
          departure_time: departure.toISOString(),
          participants_limit: finalLimit,
          is_female_only: isFemaleOnly,
          // Preserve a pooled ride's preferred vehicle; only a driver
          // ride's own vehicle is editable here.
          vehicle_type: loop.is_driver_offering ? vehicleType : (loop.vehicle_type ?? null),
          expires_at: expiresAt.toISOString(),
        })
        .eq("id", loop.id)
        .select("*, loop_members(count)")
        .single();

      if (error || !updated) {
        logger.error("Error updating loop:", error);
        toast.error(mapDbConstraintError(error, "Failed to update loop details."));
        setIsSaving(false);
        return;
      }

      // Raising capacity promotes the waitlist in the DB trigger; kick
      // the push dispatch so the 15-minute offer is announced now
      // (FRESH4 major 3).
      if (finalLimit > loop.participants_limit) {
        void dispatchNotificationPushes(session?.access_token);
      }

      // Send chat announcement if there were any changes. The edit itself
      // saved either way, but a failed announcement must be told to the
      // host — riders may otherwise never learn about the change.
      if (changes.length > 0) {
        const announced = await postChatAnnouncement(
          loop.id,
          loop.creator_id,
          `[Update] Ride updated by host:\n• ${changes.join("\n• ")}`
        );
        if (!announced) {
          toast.error(
            "Ride updated, but the chat announcement failed to send — please tell your riders about the change."
          );
        } else {
          // Push members as well as posting in chat: a time/route
          // change (and the phone-sharing reset it can cause) must
          // reach riders who are not looking at the app. The server
          // verifies this announcement and derives copy/recipients.
          notifyRideUpdatePush(loop.id, session?.access_token);
        }
      }

      // Editing into a new route or travel date can newly match
      // private route alerts, exactly like creating the ride would.
      // The server verifies the edit announcement above; the host
      // learns nothing about who (or how many) matched.
      const travelDateChanged =
        kolkataDateString(departure.toISOString()) !==
        kolkataDateString(loop.departure_time);
      if (routeChanged || travelDateChanged) {
        notifyRouteAlertPush(loop.id, session?.access_token);
      }

      if (departureMovedEarlier) {
        toast.info(
          "Departure moved earlier — phone sharing reset to off for everyone. Members must opt in again."
        );
      } else if (routeChanged) {
        toast.info(
          "Route changed — phone sharing reset to off for everyone. Members must opt in again."
        );
      }
      const updatedData = updated as unknown as {
        [key: string]: unknown;
        loop_members?: { count?: number }[];
      };
      const memberCount = updatedData.loop_members?.[0]?.count ?? currentMemberCount;
      onUpdated({
        ...(updated as unknown as Loop),
        creator: loop.creator ?? null,
        member_count: memberCount,
      });
      onClose();
    } catch (err) {
      logger.error("Unexpected error in EditLoopModal:", err);
      toast.error("An unexpected error occurred.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <ModalPortal><div className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Edit loop"
        className={`w-full max-w-sm max-h-[90vh] ${
          isPaper ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]" : isDark ? "bg-[#121214] border " + border : "bg-[#FFFFFF] border " + border
        } rounded-[32px] p-5 flex flex-col relative shadow-2xl overflow-y-auto scrollbar-hide space-y-4`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between pb-3 border-b ${isPaper ? "border-[#2A2420]/15" : "border-white/10"} shrink-0`}>
          <div className="flex items-center gap-2">
            <div className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isPaper ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]" : "bg-[#FFC554]/15 border border-[#FFC554]/30 text-[#FFC554]"} flex items-center justify-center`}>
              <Edit3 size={15} strokeWidth={2.5} />
            </div>
            <div>
              <h2 className={`text-xs font-black uppercase tracking-widest ${isPaper ? "text-[#2A2420]" : "text-[#FFC554]"}`}>
                Edit Ride Details
              </h2>
              <p className={`text-[10px] ${mutedText} font-medium`}>
                Update route, time, or capacity
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit modal"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${
              isDark ? "bg-white/10" : "bg-black/5"
            } flex items-center justify-center active:scale-90 transition-transform cursor-pointer`}
          >
            <X size={15} />
          </button>
        </div>

        {/* Route Inputs: common-place picker + free text, like creation */}
        <div className="space-y-3">
          <EditPlaceField
            label="Starting Point"
            value={startPoint}
            onChange={setStartPoint}
            placeholder="e.g., Campus Gate 2, Hostel D..."
            bg={bg}
            border={border}
            mutedText={mutedText}
            isDark={Boolean(isDark)}
            isPaper={Boolean(isPaper)}
          />
          <EditPlaceField
            label="Destination"
            value={dest}
            onChange={setDest}
            placeholder="e.g., Airport, Vijayawada, PVP Mall..."
            bg={bg}
            border={border}
            mutedText={mutedText}
            isDark={Boolean(isDark)}
            isPaper={Boolean(isPaper)}
          />
        </div>

        {/* Date and Time Picker */}
        <LoopDateTimePicker
          travelDate={travelDate}
          setTravelDate={setTravelDate}
          todayStr={todayStr}
          hour={hour}
          setHour={setHour}
          minute={minute}
          setMinute={setMinute}
          ampm={ampm}
          setAmpm={setAmpm}
          theme={theme}
        />

        {/* Capacity / Vehicle Selection */}
        <LoopCapacityPicker
          isDriverOffering={loop.is_driver_offering}
          vehicleType={vehicleType}
          setVehicleType={setVehicleType}
          limit={limit}
          setLimit={setLimit}
          minPassengerSeats={minPassengerSeats}
          minAllowedSeats={minAllowedSeats}
          currentMemberCount={currentMemberCount}
          theme={theme}
        />

        {/* Female Only Preference (Only if creator is female) */}
        {profile.gender === "female" && (
          <div className={`p-3 ${bg} border ${border} rounded-[20px] flex items-center justify-between`}>
            <div>
              <h4 className="font-bold text-xs">Female Only Ride</h4>
              <p className={`text-[10px] ${mutedText}`}>
                Restricts ride to members who self-reported as female
              </p>
              {isFemaleOnly && (
                <p className="text-[9px] text-pink-400 font-medium leading-tight mt-1 animate-fade-in">
                  Gender is self-reported, editable in Profile, shown to co-riders, and not verified by Loop.
                </p>
              )}
              {loop.is_female_only && (currentMemberCount || 1) > 1 && (
                <p className="text-[9px] text-pink-400 font-medium leading-tight mt-1">
                  Locked on: members joined this ride as female-only, so it can&apos;t be switched off.
                </p>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isFemaleOnly}
              aria-label="Female only ride"
              disabled={Boolean(loop.is_female_only) && (currentMemberCount || 1) > 1}
              onClick={() => setIsFemaleOnly(!isFemaleOnly)}
              className={`w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-pink-400 ${
                isFemaleOnly ? "bg-pink-500" : "bg-white/20"
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow-md transition-transform duration-200 ${
                  isFemaleOnly ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        )}

        {/* Actions - Equal size buttons */}
        <div className="pt-2 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className={`w-full h-12 rounded-[22px] border ${
              isDark
                ? "bg-white/5 border-white/10 hover:bg-white/10 text-white"
                : "bg-black/5 border-black/10 hover:bg-black/10 text-zinc-900"
            } font-black text-xs uppercase tracking-wider active:scale-[0.98] transition-all flex items-center justify-center cursor-pointer`}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className={`w-full h-12 ${
              isPaper
                ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105"
                : isDark 
                ? "bg-[#FFC554] hover:bg-[#FFC554]/90 text-black shadow-[#FFC554]/20" 
                : "bg-[#881337] hover:bg-[#700f2b] text-white shadow-[#881337]/20"
            } font-black rounded-[22px] text-xs uppercase tracking-[0.18em] shadow-lg disabled:opacity-50 active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer`}
          >
            {isSaving ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </div>
    </div></ModalPortal>
  );
}
