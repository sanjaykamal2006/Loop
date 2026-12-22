"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import { Plus, X, User, Info, ThumbsUp, ThumbsDown, Flag, ShieldAlert, Phone, Trash2 } from "lucide-react";
import { VehicleTypeIcon, AutoIcon, BikeIcon, ShareAutoIcon, CarIcon } from "@/components/ui/VehicleIcons";
import { triggerHaptic } from "@/lib/haptics";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import { sanitizeIndianPhoneNumber } from "@/lib/utils";
import {
  SHARED_DRIVER_SELF_REPORTED_LABEL,
  sharedDriverRatingLabel,
  validateSharedDriverInput,
  type SharedDriver,
} from "@/lib/sharedDrivers";

/**
 * Shared driver directory: drivers Loop members have added for everyone to see.
 * Name, vehicle and phone number — the number is shown to signed-in
 * Loop members so they can call the driver (the private "My Drivers" list
 * stays owner-only). Ratings are member votes, hidden until enough
 * members have voted.
 * DB contract: see src/lib/sharedDrivers.ts.
 */
export default function SharedDriverDirectory() {
  const { session, theme } = useLoop();
  const { isDark, cardBg, border, mutedText, modalBackdrop } = theme;

  const [drivers, setDrivers] = useState<SharedDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const addModalRef = useModalA11y(isAdding, () => setIsAdding(false));
  const [reporting, setReporting] = useState<SharedDriver | null>(null);
  const reportModalRef = useModalA11y(Boolean(reporting), () => setReporting(null));
  const [reportReason, setReportReason] = useState("");
  const [votingId, setVotingId] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<"all" | "auto" | "bike" | "share_auto" | "cab">("all");
  // Own entry awaiting delete confirmation (adder-only, DB-enforced).
  const [deleting, setDeleting] = useState<SharedDriver | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteModalRef = useModalA11y(Boolean(deleting), () => setDeleting(null));

  // Add-driver form: name + vehicle + phone (the number students call).
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [type, setType] = useState<"bike" | "auto" | "share_auto" | "car" | "">("");

  const fetchDrivers = useCallback(
    async (opts?: { preserveVote?: { id: string; vote: number }; silent?: boolean }) => {
      const preserveVote = opts?.preserveVote;
      // Silent refreshes (after a vote/add) update the list in place:
      // flipping to the Loading state unmounted every card, flashed the
      // directory empty and lost the scroll position on every vote.
      if (!opts?.silent) setLoading(true);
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
      if (!opts?.silent) setLoading(false);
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
      phoneNumber: phone,
    });
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const { data, error } = await supabase.rpc("add_shared_trusted_driver", {
      p_driver_name: result.value.driver_name,
      p_vehicle_type: result.value.vehicle_type,
      p_phone_number: result.value.phone_number,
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
      // Same number already listed: dedupe, not a second entry.
      toast.info("That phone number is already in the shared directory — find the driver in the list and vote instead.");
    } else {
      toast.success("Driver added to the shared directory!");
    }
    setIsAdding(false);
    setName("");
    setPhone("");
    setType("");
    void fetchDrivers({ silent: true });
  };

  const handleVote = async (driver: SharedDriver, recommend: boolean) => {
    if (votingId) return;
    triggerHaptic(8);
    setVotingId(driver.id);
    const nextVote = recommend ? 1 : -1;
    // Optimistic in-place update: the card flips immediately and the
    // list never unmounts, so scroll position survives the vote.
    const snapshot = driver;
    setDrivers((prev) =>
      prev.map((d) => {
        if (d.id !== driver.id) return d;
        const next = { ...d, my_vote: nextVote };
        // Keep a visible (>=5 votes) tally honest locally until the
        // silent refresh lands with server counts.
        if (d.upvotes !== null && d.downvotes !== null && d.vote_count !== null) {
          let up = d.upvotes;
          let down = d.downvotes;
          let count = d.vote_count;
          if (d.my_vote === 1) up -= 1;
          else if (d.my_vote === -1) down -= 1;
          else count += 1;
          if (nextVote === 1) up += 1;
          else down += 1;
          next.upvotes = up;
          next.downvotes = down;
          next.vote_count = count;
          next.rating_percent = count > 0 ? Math.round((up / count) * 100) : null;
        }
        return next;
      })
    );
    // One vote per student; voting again changes it (upsert on the PK).
    const { error } = await supabase
      .from("shared_driver_votes")
      .upsert(
        { driver_id: driver.id, voter_id: session.user.id, vote: recommend ? 1 : -1 },
        { onConflict: "driver_id,voter_id" }
      );
    setVotingId(null);
    if (error) {
      // Roll the optimistic flip back to the last server-known row.
      setDrivers((prev) => prev.map((d) => (d.id === driver.id ? snapshot : d)));
      toast.error(
        /too many/i.test(error.message || "")
          ? error.message
          : "Couldn't save your vote. Please try again."
      );
      return;
    }
    // Silent refresh so a rating that just crossed the threshold appears
    // with server counts rather than a locally guessed tally — without
    // flashing the directory to Loading or losing scroll.
    void fetchDrivers({
      preserveVote: { id: driver.id, vote: nextVote },
      silent: true,
    });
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
        toast.info("You've already reported this driver — your earlier report is in the review queue and the listing stays hidden. Review is best-effort, with no timeline.");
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
    toast.success("Report recorded — the listing is hidden right away and queued for best-effort review (no timeline).");
    void fetchDrivers({ silent: true });
    setReporting(null);
    setReportReason("");
  };

  const handleDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    // Owner-only in the DB (RLS: added_by = auth.uid()), always allowed
    // for the adder even when reported/hidden; votes cascade, reports
    // are retained detached. .select() tells us whether a row actually
    // went: a delete that matches zero rows must not look like success.
    const { data, error } = await supabase
      .from("shared_trusted_drivers")
      .delete()
      .eq("id", deleting.id)
      .select("id");
    setDeleteBusy(false);
    if (error || !data || data.length === 0) {
      toast.error(
        "Couldn't delete this entry. Only the Loop member who added it can remove it."
      );
      void fetchDrivers({ silent: true });
      return;
    }
    toast.success("Driver removed from the shared directory");
    setDrivers((prev) => prev.filter((d) => d.id !== deleting.id));
    setDeleting(null);
  };

  const vehicleLabel = (v: string) =>
    v === "share_auto" ? "Share Auto" : v === "car" || v === "cab" ? "Cab" : v || "Auto";

  const filteredDrivers = drivers.filter((d) => {
    if (filterType === "all") return true;
    if (filterType === "cab") return d.vehicle_type === "car" || d.vehicle_type === "cab";
    return d.vehicle_type === filterType;
  });

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Self-reported label, prominent and before any listing */}
      <div className="p-3.5 mb-3 bg-[#FFC554]/10 border border-[#FFC554]/25 rounded-2xl flex items-start gap-2.5">
        <ShieldAlert size={16} className="text-[#FFC554] shrink-0 mt-0.5" />
        <p className="text-xs font-bold leading-snug">
          {SHARED_DRIVER_SELF_REPORTED_LABEL}.{" "}
          <span className={mutedText}>
            Loop members (students, faculty and approved whitelist accounts) add these drivers and vote on them. Loop has not checked
            who they are — use your own judgement. A rating only appears after 5 votes from accounts at least 7 days old, and
            deleting a listing does not erase its votes or reports if the same number is added again.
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

      {/* Vehicle filter chips: wrap instead of clipping off-edge. */}
      <div className="flex flex-wrap items-center gap-1.5 mb-3 px-1 py-0.5 shrink-0" role="group" aria-label="Filter shared drivers by vehicle type">
        {[
          { id: "all", label: "All Drivers", icon: null },
          { id: "auto", label: "Auto", icon: AutoIcon },
          { id: "bike", label: "Bike", icon: BikeIcon },
          { id: "share_auto", label: "Share Auto", icon: ShareAutoIcon },
          { id: "cab", label: "Cab", icon: CarIcon },
        ].map((chip) => {
          const isSelected = filterType === chip.id;
          const Icon = chip.icon;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                triggerHaptic(8);
                setFilterType(chip.id as "all" | "auto" | "bike" | "share_auto" | "cab");
              }}
              className={`px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-all active:scale-95 border cursor-pointer flex items-center gap-1.5 ${
                isSelected
                  ? "bg-[#FFC554] text-black border-[#FFC554] shadow-sm"
                  : isDark
                  ? "bg-white/[0.04] text-zinc-400 border-white/10 hover:text-white"
                  : "bg-black/[0.04] text-zinc-600 border-black/10 hover:text-black"
              }`}
            >
              {Icon && <Icon size={14} className="shrink-0" />}
              <span>{chip.label}</span>
            </button>
          );
        })}
      </div>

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
              Be the first to add a driver other Loop members can find. Name,
              vehicle and phone number — signed-in Loop members will see the
              number and can call the driver.
            </p>
          </div>
        ) : filteredDrivers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-44 text-center space-y-2.5 px-4">
            <p className="text-xs font-black uppercase tracking-wider">
              No {filterType === "share_auto" ? "Share Auto" : filterType === "cab" ? "Cab" : filterType} drivers in the shared directory
            </p>
            <button
              type="button"
              onClick={() => {
                triggerHaptic(8);
                setFilterType("all");
              }}
              className="text-xs font-bold text-[#FFC554] underline hover:opacity-80 cursor-pointer"
            >
              Show all drivers
            </button>
          </div>
        ) : (
          filteredDrivers.map((d) => (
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
                    {d.phone_number && (
                      <span className={`text-xs font-bold ${mutedText} flex items-center gap-1.5`}>
                        <Phone size={11} className="text-[#FFC554] shrink-0" />
                        {`+91 ${d.phone_number.slice(0, 5)} ${d.phone_number.slice(5)}`}
                      </span>
                    )}
                  </div>
                  <p className={`text-[11px] font-bold ${mutedText} mt-1.5`}>
                    {sharedDriverRatingLabel(d)}
                    {d.is_mine ? " · Added by you" : ""}
                  </p>
                  {d.is_hidden && (
                    <p className="text-[11px] font-bold text-red-400 mt-1.5">
                      Hidden after a report — only you can see this listing.
                      It is in a best-effort review queue with no timeline;
                      moderation may restore or remove it, or you can
                      delete it to remove the number.
                    </p>
                  )}
                </div>
                {d.phone_number && !d.is_hidden && (
                  <a
                    href={`tel:+91${d.phone_number}`}
                    aria-label={`Call ${d.driver_name}`}
                    className="min-h-[44px] px-3.5 rounded-full bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider flex items-center gap-1.5 active:scale-95 shadow-md hover:brightness-105 transition-all shrink-0"
                  >
                    <Phone size={13} strokeWidth={2.5} />
                    <span>Call</span>
                  </a>
                )}
                {d.is_mine ? (
                  <button
                    onClick={() => setDeleting(d)}
                    aria-label={`Delete ${d.driver_name} from the shared directory`}
                    className={`min-h-[44px] px-3 rounded-full border ${isDark ? "bg-red-500/10 border-red-500/30 text-red-400 hover:bg-red-500/20" : "bg-red-50 border-red-200 text-red-700 hover:bg-red-100"} font-black text-[11px] uppercase tracking-wider flex items-center gap-1.5 active:scale-95 transition-colors shrink-0`}
                  >
                    <Trash2 size={13} strokeWidth={2.5} />
                    <span>Delete</span>
                  </button>
                ) : (
                  <button
                    onClick={() => setReporting(d)}
                    aria-label={`Report ${d.driver_name}`}
                    className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/5" : "bg-black/5"} text-zinc-400 hover:text-red-400 flex items-center justify-center active:scale-90 transition-colors shrink-0`}
                  >
                    <Flag size={14} strokeWidth={2.5} />
                  </button>
                )}
              </div>

              {!d.is_hidden && (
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
              )}
              {!d.is_hidden && d.my_vote !== null && (
                <p className={`text-[10px] font-bold ${mutedText} mt-1.5 text-center`}>
                  Your vote is counted — tap the other side to change it.
                </p>
              )}
            </div>
          ))
        )}
      </div>

      {/* Add shared driver modal */}
      {isAdding && (
        <ModalPortal><div className={`fixed inset-0 z-[100] flex items-center justify-center ${modalBackdrop} p-4 animate-fade-in`}>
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
                Everyone on Loop will see this name, vehicle and phone
                number. {SHARED_DRIVER_SELF_REPORTED_LABEL}. Only add
                drivers who agreed to share their number with signed-in Loop members (students, faculty and approved whitelist accounts).
              </p>
            </div>

            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                  Vehicle Type
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    [
                      { id: "bike", label: "Bike", icon: BikeIcon },
                      { id: "auto", label: "Auto", icon: AutoIcon },
                      { id: "share_auto", label: "Share Auto", icon: ShareAutoIcon },
                      { id: "car", label: "Cab", icon: CarIcon },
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
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-70"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                  Phone Number
                </label>
                <div className={`flex items-center gap-3 px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl`}>
                  <Phone size={16} className={mutedText} />
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(sanitizeIndianPhoneNumber(e.target.value))}
                    onPaste={(e) => {
                      const cleaned = sanitizeIndianPhoneNumber(e.clipboardData.getData("text"));
                      if (cleaned.length === 10) {
                        e.preventDefault();
                        setPhone(cleaned);
                      }
                    }}
                    placeholder="9876543210"
                    className="flex-1 bg-transparent text-sm font-bold outline-none placeholder:opacity-70"
                  />
                </div>
                <p className={`text-[10px] font-bold ${mutedText}`}>
                  Required — signed-in Loop members use this number to call the driver, and it stops the same driver being listed twice.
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
        </div></ModalPortal>
      )}

      {/* Delete confirmation (own shared entry only) */}
      {deleting && (
        <ModalPortal><div className={`fixed inset-0 z-[100] flex items-center justify-center ${modalBackdrop} p-4 animate-fade-in`}>
          <div
            ref={deleteModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Delete ${deleting.driver_name} from the shared directory`}
            className={`w-full max-w-md ${isDark ? "bg-[#121214]" : "bg-[#FFFFFF]"} border ${border} rounded-[32px] p-6 space-y-4 shadow-2xl`}
          >
            <h2 className="text-lg font-black uppercase tracking-tight">Delete Shared Driver?</h2>
            <p className={`text-xs font-bold leading-snug ${mutedText}`}>
              Remove {deleting.driver_name} from the shared directory? The
              listing, its phone number and all member votes on it are
              deleted for everyone. This cannot be undone — you would have
              to add the driver again, and a re-added listing starts
              fresh: past reports and votes do not carry over. Reports
              about it are kept without the listing attached.
            </p>
            <div className="space-y-2">
              <button
                onClick={handleDelete}
                disabled={deleteBusy}
                className="w-full py-3.5 bg-red-500 text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] disabled:opacity-50 transition-transform"
              >
                {deleteBusy ? "Deleting..." : `Yes, Delete ${deleting.driver_name}`}
              </button>
              <button
                onClick={() => setDeleting(null)}
                disabled={deleteBusy}
                className={`w-full py-3 ${cardBg} border ${border} rounded-2xl font-black text-xs uppercase tracking-wider active:scale-[0.98] disabled:opacity-50 transition-transform`}
              >
                Keep Driver
              </button>
            </div>
          </div>
        </div></ModalPortal>
      )}

      {/* Report modal */}
      {reporting && (
        <ModalPortal><div className={`fixed inset-0 z-[100] flex items-center justify-center ${modalBackdrop} p-4 animate-fade-in`}>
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
              Reporting {reporting.driver_name} hides the listing from the
              directory right away and queues it for review. Review is
              best-effort with no review timeline or guaranteed outcome;
              moderation may restore or remove it. You can report at
              most 3 drivers per day.
            </p>
            <div className="space-y-1.5">
              <label className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
                What happened? (optional)
              </label>
              <textarea
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                placeholder="e.g. Wrong number, rude behaviour, not this driver"
                rows={3}
                maxLength={500}
                className={`w-full px-4 py-2.5 ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} rounded-2xl text-sm font-bold outline-none placeholder:opacity-70 resize-none`}
              />
            </div>
            <button
              onClick={handleReport}
              className="w-full py-3.5 bg-red-500 text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg active:scale-[0.98] transition-transform"
            >
              Send Report
            </button>
          </div>
        </div></ModalPortal>
      )}
    </div>
  );
}
