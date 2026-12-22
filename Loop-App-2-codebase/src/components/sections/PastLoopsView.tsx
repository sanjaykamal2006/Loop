"use client";

import React, { useState, useEffect, useCallback } from "react";
import { logger } from "@/lib/logger";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { enrichLoopsWithDisplay } from "@/lib/loopDisplay";
import { LOOP_SELECT_COLUMNS } from "@/lib/loopFeed";
import { chatReadOnlyMessage } from "@/lib/rideState";
import {
  History,
  MapPin,
  Clock,
  Users,
  ArrowRight,
  ArrowLeft,
  RefreshCw,
  CheckCircle2,
  XCircle,
  MessageSquare,
  Hourglass,
} from "lucide-react";
import { VehicleTypeIcon } from "@/components/ui/VehicleIcons";
import { triggerHaptic } from "@/lib/haptics";
import type { Loop } from "@/lib/types";

interface MyRide extends Loop {
  waitlist_status?: "waiting" | "offered" | null;
  waitlist_offer_expires_at?: string | null;
}

function isPastRide(loop: Loop, nowMs: number): boolean {
  if (loop.status === "ended" || loop.status === "cancelled") return true;
  if (loop.expires_at && new Date(loop.expires_at).getTime() < nowMs) return true;
  return false;
}

/**
 * My Rides (view id stays "past-loops" to avoid routing churn):
 * upcoming hosted/joined/waitlisted rides and past rides in tabs.
 * Past rides are purged 7 days after departure — not a permanent
 * archive, and the copy says so.
 */
export default function PastLoopsView() {
  const { session, setView, setSelectedLoop, formatTime, theme, setChatSource } = useLoop();
  const { isDark, cardBg, border, mutedText } = theme;
  const [tab, setTab] = useState<"upcoming" | "past">("upcoming");
  const [rides, setRides] = useState<MyRide[]>([]);
  const [loading, setLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const fetchRides = useCallback(
    async (isManualRefresh = false) => {
      if (isManualRefresh) setIsSyncing(true);
      try {
        const [createdRes, memberRes, waitlistRes] = await Promise.all([
          supabase.from("loops").select(LOOP_SELECT_COLUMNS).eq("creator_id", session.user.id),
          supabase.from("loop_members").select(`loop_id, loops(${LOOP_SELECT_COLUMNS})`).eq("user_id", session.user.id),
          supabase
            .from("ride_waitlist")
            .select(`loop_id, status, offer_expires_at, loops(${LOOP_SELECT_COLUMNS})`)
            .eq("user_id", session.user.id)
            .in("status", ["waiting", "offered"]),
        ]);
        if (createdRes.error) throw createdRes.error;
        if (memberRes.error) throw memberRes.error;

        const byId = new Map<string, MyRide>();
        for (const l of (createdRes.data || []) as unknown as Loop[]) byId.set(l.id, l);
        for (const r of memberRes.data || []) {
          const l = r.loops as unknown as Loop | null;
          if (l) byId.set(l.id, l);
        }
        if (!waitlistRes.error) {
          for (const r of waitlistRes.data || []) {
            const l = r.loops as unknown as Loop | null;
            if (l && !byId.has(l.id)) {
              byId.set(l.id, {
                ...l,
                waitlist_status: r.status as "waiting" | "offered",
                waitlist_offer_expires_at: r.offer_expires_at,
              });
            }
          }
        }

        const enriched = await enrichLoopsWithDisplay(Array.from(byId.values()));
        const merged = enriched.map((l) => ({
          ...l,
          waitlist_status: byId.get(l.id)?.waitlist_status ?? null,
          waitlist_offer_expires_at: byId.get(l.id)?.waitlist_offer_expires_at ?? null,
        })) as MyRide[];
        setRides(merged);
        setLoadFailed(false);
      } catch (err) {
        logger.error("Error fetching my rides:", err);
        setLoadFailed(true);
      } finally {
        setLoading(false);
        setIsSyncing(false);
      }
    },
    [session.user.id]
  );

  useEffect(() => {
    void fetchRides();
  }, [fetchRides]);

  const nowMs = Date.now();
  const upcoming = rides
    .filter((l) => !isPastRide(l, nowMs))
    .sort((a, b) => new Date(a.departure_time).getTime() - new Date(b.departure_time).getTime());
  const past = rides
    .filter((l) => isPastRide(l, nowMs))
    .sort((a, b) => new Date(b.departure_time).getTime() - new Date(a.departure_time).getTime());
  const shown = tab === "upcoming" ? upcoming : past;

  const handleSelectLoop = (loop: Loop) => {
    triggerHaptic(12);
    setSelectedLoop(loop);
    setView("ride-details");
  };

  const handleOpenChat = (loop: Loop) => {
    triggerHaptic(12);
    setSelectedLoop(loop);
    setChatSource("ride-details");
    setView("chat");
  };

  const tabBtn = (value: "upcoming" | "past", label: string, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      onClick={() => setTab(value)}
      className={`flex-1 min-h-[44px] rounded-full text-xs font-black uppercase tracking-wider active:scale-[0.98] transition-all cursor-pointer ${
        tab === value
          ? isDark
            ? "bg-[#FFC554] text-black"
            : "bg-[#FFC554] text-black"
          : `${cardBg} border ${border} ${mutedText}`
      }`}
    >
      {label} ({count})
    </button>
  );

  return (
    <div className="space-y-4 pt-1 pb-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              triggerHaptic(10);
              setView("home");
            }}
            aria-label="Back to home"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 transition-transform shadow-sm cursor-pointer`}
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <h2 className="text-xl font-black uppercase tracking-tight">My Rides</h2>
            <p className={`text-[11px] font-bold ${mutedText}`}>
              Rides you host, joined, or are waiting for
            </p>
          </div>
        </div>
        <button
          onClick={() => {
            triggerHaptic(10);
            void fetchRides(true);
          }}
          disabled={loading || isSyncing}
          aria-label="Refresh my rides"
          className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 transition-transform shrink-0 cursor-pointer`}
        >
          <RefreshCw size={14} className={loading || isSyncing ? "animate-spin text-[#FFC554]" : "opacity-70"} />
        </button>
      </div>

      <div className="flex gap-2" role="tablist" aria-label="My rides">
        {tabBtn("upcoming", "Upcoming", upcoming.length)}
        {tabBtn("past", "Past", past.length)}
      </div>

      {loading && rides.length === 0 && (
        <div role="status" className="space-y-3 pt-1">
          {[1, 2, 3].map((i) => (
            <div key={i} className={`p-4 ${cardBg} border ${border} rounded-[24px] space-y-3 animate-pulse`}>
              <div className={`h-4 w-44 rounded-md ${isDark ? "bg-white/15" : "bg-black/15"}`} />
              <div className={`h-3 w-24 rounded-full ${isDark ? "bg-white/10" : "bg-black/10"}`} />
            </div>
          ))}
        </div>
      )}

      {!loading && loadFailed && rides.length === 0 && (
        <p role="alert" className={`text-xs font-bold text-center py-10 ${mutedText}`}>
          Couldn&apos;t load your rides. Use refresh above to try again.
        </p>
      )}

      {!loading && !loadFailed && shown.length === 0 && (
        <div className="py-14 flex flex-col items-center justify-center text-center space-y-4 px-4">
          <div className="w-20 h-20 rounded-[28px] bg-[#FFC554]/10 border border-[#FFC554]/20 flex items-center justify-center text-[#FFC554] shadow-lg">
            <History size={36} strokeWidth={2.2} />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-black uppercase tracking-tight">
              {tab === "upcoming" ? "No upcoming rides" : "No past rides"}
            </h3>
            <p className={`text-xs font-medium ${mutedText} max-w-[260px] leading-relaxed`}>
              {tab === "upcoming"
                ? "Rides you create, join, or wait for will appear here."
                : "Finished rides appear here until they are purged, 7 days after the scheduled departure — this is not a permanent archive."}
            </p>
          </div>
          <button
            onClick={() => {
              triggerHaptic(12);
              setView("home");
            }}
            className="mt-2 min-h-[44px] px-6 rounded-full bg-[#FFC554] text-black font-black text-xs uppercase tracking-wider active:scale-95 shadow-xl transition-transform cursor-pointer"
          >
            Find rides
          </button>
        </div>
      )}

      {shown.length > 0 && (
        <div className="space-y-3">
          {shown.map((loop, idx) => {
            const isCancelled = loop.status === "cancelled";
            const isOffered = loop.waitlist_status === "offered";
            const chatClosed = chatReadOnlyMessage(loop) !== null;
            const dateStr = new Date(loop.departure_time || loop.created_at).toLocaleDateString(
              "en-IN",
              { day: "numeric", month: "short", year: "numeric" }
            );
            return (
              <div
                key={loop.id}
                role="button"
                tabIndex={0}
                aria-label={`Ride to ${loop.destination}. View details.`}
                style={{ "--stagger-delay": `${Math.min(idx, 8) * 45}ms` } as React.CSSProperties}
                onClick={() => handleSelectLoop(loop)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleSelectLoop(loop);
                  }
                }}
                className={`p-3.5 sm:p-4 ${cardBg} border ${border} rounded-[24px] space-y-3 shadow-sm hover:border-[#FFC554]/40 transition-all duration-150 cursor-pointer active:scale-[0.965] animate-card-enter focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <div className={`w-11 h-11 rounded-[16px] flex items-center justify-center shrink-0 ${isDark ? "bg-white/[0.04] border border-white/10" : "bg-black/[0.04] border border-black/10"}`}>
                      <VehicleTypeIcon vehicleType={loop.vehicle_type} size={20} className={isDark ? "text-[#FFC554]" : "text-[#8A5A00]"} strokeWidth={2} />
                    </div>
                    <div className="flex-1 min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 text-xs font-bold opacity-60">
                        <MapPin size={12} className="text-[#FFC554] shrink-0" />
                        <span className="truncate">{loop.start_point || "Campus"}</span>
                        <ArrowRight size={11} className="shrink-0 opacity-40" />
                      </div>
                      <h3 className={`text-sm sm:text-base font-black uppercase tracking-tight line-clamp-1 ${isDark ? "text-white" : "text-zinc-900"}`}>
                        {loop.destination}
                      </h3>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {isOffered ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-400 border border-amber-500/30">
                        <Hourglass size={11} /> Seat held — claim it
                      </span>
                    ) : loop.waitlist_status === "waiting" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20">
                        <Hourglass size={11} /> Waiting list
                      </span>
                    ) : isCancelled ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-zinc-500/10 text-zinc-400 border border-zinc-500/20">
                        <XCircle size={11} /> Cancelled
                      </span>
                    ) : tab === "past" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        <CheckCircle2 size={11} /> Completed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        {loop.creator_id === session.user.id ? "Hosting" : "Joined"}
                      </span>
                    )}
                  </div>
                </div>

                <div className={`flex items-center justify-between pt-2.5 border-t ${isDark ? "border-white/5" : "border-black/5"} text-[11px] font-bold opacity-75`}>
                  <div className="flex items-center gap-1.5">
                    <Clock size={13} className="text-[#FFC554]" />
                    <span>{dateStr}</span>
                    {loop.departure_time && <span className="opacity-60">• {formatTime(loop.departure_time)}</span>}
                  </div>
                  <div className="flex items-center gap-3">
                    {!loop.waitlist_status && (
                      <button
                        type="button"
                        aria-label={`${chatClosed ? "View read-only chat" : "Open chat"} for ride to ${loop.destination}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenChat(loop);
                        }}
                        className="flex items-center gap-1 min-h-[36px] px-2.5 rounded-full bg-[#FFC554]/10 border border-[#FFC554]/25 text-[#FFC554] text-[10px] font-black uppercase tracking-wider active:scale-95 transition-transform cursor-pointer"
                      >
                        <MessageSquare size={11} strokeWidth={2.5} />
                        {chatClosed ? "Chat (read-only)" : "Chat"}
                      </button>
                    )}
                    {loop.total_fare ? <span className="text-[#FFC554] font-black">₹{loop.total_fare}</span> : null}
                    <div className="flex items-center gap-1">
                      <Users size={12} />
                      <span>{loop.member_count ?? "—"}/{loop.participants_limit || 8}</span>
                    </div>
                  </div>
                </div>
                {isOffered && loop.waitlist_offer_expires_at && (
                  <p className="text-[11px] font-bold text-amber-400">
                    Seat held until {formatTime(loop.waitlist_offer_expires_at)} — open the ride to claim it.
                  </p>
                )}
              </div>
            );
          })}
          {tab === "past" && (
            <p className={`text-[11px] font-medium text-center ${mutedText}`}>
              Past rides are purged 7 days after departure — this is not a permanent archive.
              Chat stays open until 1 day after departure, then read-only.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
