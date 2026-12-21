"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import { Plus, X, User, Info, ThumbsUp, ThumbsDown, Flag, ShieldAlert } from "lucide-react";
import { VehicleTypeIcon, AutoIcon, BikeIcon, ShareAutoIcon } from "@/components/ui/VehicleIcons";
import { triggerHaptic } from "@/lib/haptics";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import {
  SHARED_DRIVER_SELF_REPORTED_LABEL,
  sharedDriverRatingLabel,
  validateSharedDriverInput,
  type SharedDriver,
} from "@/lib/sharedDrivers";

/**
 * Shared driver directory: drivers students have added for everyone to see.
 * Name + vehicle/plate only — phone numbers are never published here (the
 * private "My Drivers" list is where a student keeps numbers they trust).
 * Ratings are student votes, hidden until enough students have voted.
 * DB contract: see src/lib/sharedDrivers.ts.
 */
export default function SharedDriverDirectory() {
  const { session, theme } = useLoop();
  const { isDark, cardBg, border, mutedText } = theme;

  const [drivers, setDrivers] = useState<SharedDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const addModalRef = useModalA11y(isAdding, () => setIsAdding(false));
  const [reporting, setReporting] = useState<SharedDriver | null>(null);
  const reportModalRef = useModalA11y(Boolean(reporting), () => setReporting(null));
  const [reportReason, setReportReason] = useState("");
  const [votingId, setVotingId] = useState<string | null>(null);

  // Add-driver form. Deliberately no phone field.
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const [type, setType] = useState<"bike" | "auto" | "share_auto" | "">("");

  const fetchDrivers = useCallback(
    async (preserveVote?: { id: string; vote: number }) => {
      setLoading(true);
      const { data, error } = await supabase.rpc("get_shared_trusted_drivers");
      if (error) {
        setLoadFailed(true);
      } else {
        setLoadFailed(false);
        const rows = (data || []) as unknown as SharedDriver[];
        // A refetch racing the vote write must not un-show the vote the
        // student just cast.
        setDrivers(
          preserveVote
            ? rows.map((d) =>
                d.id === preserveVote.id ? { ...d, my_vote: preserveVote.vote } : d
              )
            : rows
        );
      }
      setLoading(false);
    },
    []
  );

  useEffect(() => {
    fetchDrivers();
  }, [fetchDrivers]);

  const handleAdd = async () => {
    const result = validateSharedDriverInput({
      driverName: name,
      vehicleType: type,
      plateNumber: plate,
    });
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const { data, error } = await supabase.rpc("add_shared_trusted_driver", {
      p_driver_name: result.value.driver_name,
      p_vehicle_type: result.value.vehicle_type,
      p_plate_number: result.value.plate_number,
    });

    if (error) {
      toast.error(
        /too many/i.test(error.message || "")
          ? error.message
          : "Failed to add driver. Please try again."
      );
      return;
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      | { id: string; created: boolean }
      | undefined;
    if (row && !row.created) {
      // Same plate already listed: dedupe, not a second entry.
      toast.info("That plate is already in the shared directory — find the driver in the list and vote instead.");
    } else {
      toast.success("Driver added to the shared directory!");
    }
    setIsAdding(false);
    setName("");
    setPlate("");
    setType("");
    fetchDrivers();
  };

  const handleVote = async (driver: SharedDriver, recommend: boolean) => {
    if (votingId) return;
    triggerHaptic(8);
    setVotingId(driver.id);
    // One vote per student; voting again changes it (upsert on the PK).
    const { error } = await supabase
      .from("shared_driver_votes")
      .upsert(
        { driver_id: driver.id, voter_id: session.user.id, vote: recommend ? 1 : -1 },
        { onConflict: "driver_id,voter_id" }
      );
    setVotingId(null);
    if (error) {
      toast.error(
        /too many/i.test(error.message || "")
          ? error.message
          : "Couldn't save your vote. Please try again."
      );
      return;
    }
    setDrivers((prev) =>
      prev.map((d) => (d.id === driver.id ? { ...d, my_vote: recommend ? 1 : -1 } : d))
    );
    // Refresh so a rating that just crossed the threshold appears with
    // server counts rather than a locally guessed tally.
    fetchDrivers({ id: driver.id, vote: recommend ? 1 : -1 });
  };

  const handleReport = async () => {
    if (!reporting) return;
    const { error } = await supabase.from("shared_driver_reports").insert({
      driver_id: reporting.id,
      reporter_id: session.user.id,
      reason: reportReason.trim() ? reportReason.trim().slice(0, 500) : null,
    });
    if (error) {
      if (error.code === "23505" || /duplicate|unique/i.test(error.message || "")) {
        toast.info("You've already reported this driver — your earlier report is recorded for review.");
        setReporting(null);
        setReportReason("");
      } else {
        toast.error(
          /too many/i.test(error.message || "")
            ? error.message
            : "Couldn't send the report. Please try again."
        );
      }
      return;
    }
    toast.success("Report recorded. It will be reviewed — the listing stays up until then.");
    setReporting(null);
    setReportReason("");
  };

  const vehicleLabel = (v: string) =>
    v === "share_auto" ? "Share Auto" : v || "Auto";

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Self-reported label, prominent and before any listing */}
      <div className="p-3.5 mb-3 bg-[#FFC554]/10 border border-[#FFC554]/25 rounded-2xl flex items-start gap-2.5">
        <ShieldAlert size={16} className="text-[#FFC554] shrink-0 mt-0.5" />
        <p className="text-xs font-bold leading-snug">
          {SHARED_DRIVER_SELF_REPORTED_LABEL}.{" "}
          <span className={mutedText}>
            Students add these drivers and vote on them. Loop has not checked
            who they are — use your own judgement, and keep phone numbers in
            your private list.
          </span>
        </p>
      </div>

      <button
        onClick={() => setIsAdding(true)}
        className="mb-3 w-full py-3 rounded-2xl bg-[#FFC554] text-black font-black text-xs uppercase tracking-widest flex items-center justify-center gap-1.5 active:scale-[0.98] shadow-md"
      >
        <Plus strokeWidth={3} size={16} />
        Add a driver for everyone
      </button>

      <div className="flex-1 overflow-y-auto space-y-3 pb-8 scrollbar-hide px-1">
        {loading ? (
          <p className={`text-center text-sm font-bold ${mutedText} mt-10`}>
            Loading shared drivers...
          </p>
        ) : loadFailed ? (
          <div className="flex flex-col items-center justify-center h-48 text-center space-y-3 px-4">
            <p className="text-xs font-black uppercase tracking-[0.2em]">
              Couldn&apos;t load the shared directory
            </p>
            <p className={`text-xs font-medium ${mutedText} max-w-[240px]`}>
              This is a loading problem, not an empty directory. Check your
              connection and try again.
            </p>
            <button
              onClick={() => fetchDrivers()}
              className="px-5 py-2.5 rounded-full bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider active:scale-95 shadow-md"
            >
              Retry
            </button>
          </div>
        ) : drivers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-center space-y-3 px-4">
            <p className="text-xs font-black uppercase tracking-[0.2em]">
              No shared drivers yet
            </p>
            <p className={`text-xs font-medium ${mutedText} max-w-[240px]`}>
              Be the first to add a driver other students can find. Name,
              vehicle and plate only — phone numbers are not published.
            </p>
          </div>
        ) : (
          drivers.map((d) => (
            <div
              key={d.id}
              className={`p-4 ${cardBg} border ${border} rounded-[24px] shadow-sm`}
            >
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 shrink-0 bg-[#FFC554]/10 rounded-2xl flex items-center justify-center text-[#FFC554]">
                  <VehicleTypeIcon vehicleType={d.vehicle_type} size={22} strokeWidth={2} />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-black text-sm uppercase tracking-tight break-words leading-snug">
                    {d.driver_name}
                  </h3>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <span className="text-[8px] font-black uppercase tracking-wider bg-[#FFC554]/15 text-[#FFC554] border border-[#FFC554]/25 px-1.5 py-0.5 rounded-md shrink-0">
                      {vehicleLabel(d.vehicle_type)}
                    </span>
                    {d.plate_number && (
                      <span className={`text-xs font-bold ${mutedText}`}>
                        {d.plate_number}
                      </span>
                    )}
                  </div>
                  <p className={`text-[11px] font-bold ${mutedText} mt-1.5`}>
                    {sharedDriverRatingLabel(d)}
                    {d.is_mine ? " · Added by you" : ""}
                  </p>
                </div>
                <button
                  onClick={() => setReporting(d)}
                  aria-label={`Report ${d.driver_name}`}
                  className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/5" : "bg-black/5"} text-zinc-400 hover:text-red-400 flex items-center justify-center active:scale-90 transition-colors shrink-0`}
                >
                  <Flag size={14} strokeWidth={2.5} />
                </button>
              </div>

              <div className="flex items-center gap-2 mt-3">
                <button
                  onClick={() => handleVote(d, true)}
                  disabled={votingId === d.id}
                  aria-pressed={d.my_vote === 1}
                  aria-label={`Recommend ${d.driver_name}`}
                  className={`flex-1 min-h-[44px] rounded-full font-black text-[11px] uppercase tracking-wider flex items-center justify-center gap-1.5 active:scale-95 transition-all border ${
                    d.my_vote === 1
                      ? "bg-[#FFC554] text-black border-[#FFC554]"
                      : `${isDark ? "bg-white/[0.04]" : "bg-black/[0.04]"} ${border} ${mutedText}`
                  }`}
                >
                  <ThumbsUp size={13} strokeWidth={2.5} />
                  Recommend
                </button>
                <button
                  onClick={() => handleVote(d, false)}
                  disabled={votingId === d.id}
                  aria-pressed={d.my_vote === -1}
                  aria-label={`Don't recommend ${d.driver_name}`}
                  className={`flex-1 min-h-[44px] rounded-full font-black text-[11px] uppercase tracking-wider flex items-center justify-center gap-1.5 active:scale-95 transition-all border ${
                    d.my_vote === -1
                      ? "bg-red-500 text-white border-red-500"
                      : `${isDark ? "bg-white/[0.04]" : "bg-black/[0.04]"} ${border} ${mutedText}`
                  }`}
                >
                  <ThumbsDown size={13} strokeWidth={2.5} />
                  Don&apos;t recommend
                </button>
              </div>
              {d.my_vote !== null && (
                <p className={`text-[10px] font-bold ${mutedText} mt-1.5 text-center`}>
                  Your vote is counted — tap the other side to change it.
                </p>
              )}
            </div>
          ))
        )}
      </div>

      {/* Add shared driver modal — no phone field, by design */}
      {isAdding && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-xl p-4 animate-fade-in">
          <div
            ref={addModalRef}
            role="dialog"
            aria-modal="true"
            aria-label="Add shared driver"
            className={`w-full max-w-md max-h-[85vh] flex flex-col overflow-y-auto scrollbar-hide ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-6 space-y-4 shadow-2xl`}
          >
            <div className="flex items-center justify-between shrink-0 pb-1 border-b border-white/10">
              <h2 className="text-lg font-black uppercase tracking-tight">Add Shared Driver</h2>
              <button
                onClick={() => setIsAdding(false)}
                aria-label="Close"
                className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform`}
              >
                <X size={16} strokeWidth={2.5} />
              </button>
            </div>

            <div className="p-3.5 bg-[#FFC554]/10 border border-[#FFC554]/25 rounded-2xl flex items-start gap-2.5">
              <Info size={16} className="text-[#FFC554] shrink-0 mt-0.5" />
              <p className="text-xs font-bold leading-snug">
                Everyone on Loop will see this name and vehicle.{" "}
                {SHARED_DRIVER_SELF_REPORTED_LABEL}. Phone numbers are not
                published — there is no phone field here on purpose. Keep
                numbers in your private list.
              </p>
            </div>

            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                  Vehicle Type
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "bike", label: "Bike", icon: BikeIcon },
                      { id: "auto", label: "Auto", icon: AutoIcon },
                      { id: "share_auto", label: "Share Auto", icon: ShareAutoIcon },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setType(t.id)}
                      className={`flex flex-col items-center justify-center py-2.5 gap-1 rounded-2xl border ${type === t.id ? "bg-[#FFC554] border-[#FFC554] text-black shadow-md" : `${isDark ? "bg-white/5" : "bg-black/5"} border-transparent ${mutedText}`}`}
                    >
                      <t.icon className="w-5 h-5" />
                      <span className="text-[10px] font-black uppercase tracking-tight text-center leading-tight mt-0.5">
                        {t.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                  Driver Name
                </label>
                <div className={`flex items-center gap-3 px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl`}>
                  <User size={16} className={mutedText} />
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Driver's Name"
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-40"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                  Plate Number
                </label>
                <div className={`flex items-center gap-3 px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl`}>
                  <input
                    value={plate}
                    onChange={(e) => setPlate(e.target.value.toUpperCase())}
                    placeholder="AP39AB1234"
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-40 uppercase"
                  />
                </div>
                <p className={`text-[10px] font-bold ${mutedText}`}>
                  Required — the plate stops the same driver being listed twice, and helps students spot the vehicle.
                </p>
              </div>
            </div>

            <button
              onClick={handleAdd}
              className="w-full py-3.5 bg-[#FFC554] text-black rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] transition-transform"
            >
              Add to Shared Directory
            </button>
          </div>
        </div>
      )}

      {/* Report modal */}
      {reporting && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-xl p-4 animate-fade-in">
          <div
            ref={reportModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Report ${reporting.driver_name}`}
            className={`w-full max-w-md ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-6 space-y-4 shadow-2xl`}
          >
            <div className="flex items-center justify-between shrink-0 pb-1 border-b border-white/10">
              <h2 className="text-lg font-black uppercase tracking-tight">Report Driver</h2>
              <button
                onClick={() => setReporting(null)}
                aria-label="Close"
                className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform`}
              >
                <X size={16} strokeWidth={2.5} />
              </button>
            </div>
            <p className={`text-xs font-bold leading-snug ${mutedText}`}>
              Reporting {reporting.driver_name} records your report for review.
              The listing is not removed automatically — it stays up until it
              has been reviewed.
            </p>
            <div className="space-y-1.5">
              <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                What happened? (optional)
              </label>
              <textarea
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                placeholder="e.g. Wrong plate, rude behaviour, not this driver"
                rows={3}
                maxLength={500}
                className={`w-full px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl text-sm font-bold outline-none placeholder:opacity-40 resize-none`}
              />
            </div>
            <button
              onClick={handleReport}
              className="w-full py-3.5 bg-red-500 text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] transition-transform"
            >
              Send Report
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
