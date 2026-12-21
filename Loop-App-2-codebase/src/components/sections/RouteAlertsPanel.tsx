"use client";

import React, { useCallback, useEffect, useState } from "react";
import { BellRing, ChevronDown, Trash2 } from "lucide-react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import { toast } from "@/components/ui/NativeToast";
import { triggerHaptic } from "@/lib/haptics";
import { getLocalTodayStr, formatShortDate } from "@/lib/dateFormatter";
import { isNotificationEnabled } from "@/lib/notifications";
import {
  MAX_ACTIVE_ROUTE_ALERTS,
  ROUTE_ALERT_MAX_ADVANCE_DAYS,
  normalizeRouteText,
} from "@/lib/reminders";
import {
  COMMON_PLACES,
  isCommonPlaceLabel,
  matchCommonPlace,
  normalizePlaceText,
} from "@/lib/places";

interface RouteAlert {
  id: string;
  from_location: string;
  to_location: string;
  travel_date: string;
}

function maxAlertDateStr(): string {
  const d = new Date();
  d.setDate(d.getDate() + ROUTE_ALERT_MAX_ADVANCE_DAYS);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Private route alerts ("notify me"): the student saves a from/to/date
 * and gets a push if a matching ride is created — or edited into that
 * route/date — for that date. This is deliberately NOT a public board
 * — RLS scopes every row to its owner, other students never see the
 * alert, and the ride host is not told who, or how many, were alerted.
 * Alerts expire after their date (server purge); at most 5 active at
 * once (DB-enforced, mirrored here for honest copy). From/to offer the
 * common-places picker plus free text; a typed alias (BZA, PNBS) is
 * stored as the canonical place so matching can use the alias list.
 */

const OTHER_PLACE = "__other__";

/**
 * Common-place picker + free-text field for one alert endpoint, the
 * same contract as ride creation: picking a place stores its
 * canonical label; "Other" (or typing) keeps free text.
 */
function AlertPlaceField({
  label,
  inputLabel,
  value,
  onChange,
  placeholder,
  inputClass,
  isDark,
  isPaper,
}: {
  label: string;
  inputLabel: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  inputClass: string;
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
  return (
    <div className="space-y-1.5">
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
        className={`${inputClass} cursor-pointer ${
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
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={inputLabel}
        placeholder={placeholder}
        maxLength={80}
        className={inputClass}
      />
    </div>
  );
}

export default function RouteAlertsPanel() {
  const { session, theme } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText } = theme;
  const userId = session?.user?.id ?? "";

  const [expanded, setExpanded] = useState(false);
  const [alerts, setAlerts] = useState<RouteAlert[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchAlerts = useCallback(async () => {
    if (!userId) return;
    try {
    const { data, error } = await supabase
      .from("route_alerts")
      .select("id, from_location, to_location, travel_date")
      .eq("user_id", userId)
      .gte("travel_date", getLocalTodayStr())
      .order("travel_date", { ascending: true });
    if (error) {
      logger.warn("RouteAlertsPanel: fetch failed:", error.message);
      setLoadFailed(true);
      setLoaded(true);
      return;
    }
    setLoadFailed(false);
    setAlerts(data ?? []);
    setLoaded(true);
    } catch {
      setLoadFailed(true);
      setLoaded(true);
    }
  }, [userId]);

  useEffect(() => {
    void fetchAlerts();
  }, [fetchAlerts]);

  const atCap = alerts.length >= MAX_ACTIVE_ROUTE_ALERTS;
  const notificationsOn = isNotificationEnabled(userId);

  const handleCreate = async () => {
    const fromRaw = from.trim().replace(/\s+/g, " ");
    const toRaw = to.trim().replace(/\s+/g, " ");
    if (fromRaw.length < 2 || toRaw.length < 2) {
      toast.error("Enter both a starting point and a destination.");
      return;
    }
    // Store the canonical common-place label when the text names one
    // (typed alias included: "BZA" is saved as "Vijayawada Railway
    // Station"), so the alert list reads clearly and server matching
    // compares place to place instead of guessing from wording.
    const fromTrimmed = matchCommonPlace(fromRaw)?.label ?? fromRaw;
    const toTrimmed = matchCommonPlace(toRaw)?.label ?? toRaw;
    if (normalizeRouteText(fromTrimmed) === normalizeRouteText(toTrimmed)) {
      toast.error("Starting point and destination cannot be the same.");
      return;
    }
    if (!date) {
      toast.error("Pick the date you want to travel.");
      return;
    }
    if (atCap) {
      toast.error(
        `You already have ${MAX_ACTIVE_ROUTE_ALERTS} active route alerts. Delete one to add another.`
      );
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from("route_alerts").insert({
        user_id: userId,
        from_location: fromTrimmed,
        to_location: toTrimmed,
        travel_date: date,
      });
      if (error) {
        logger.warn("RouteAlertsPanel: insert failed:", error.message);
        toast.error(
          error.code === "23505"
            ? "You already have an alert for that route and date."
            : error.message || "Couldn't save the alert. Please try again."
        );
        return;
      }
      triggerHaptic(10);
      toast.success(
        notificationsOn
          ? "Route alert set — we'll send a best-effort push if a matching ride is created or edited to match."
          : "Route alert set. Turn notifications on in Profile so we can push you."
      );
      setFrom("");
      setTo("");
      setDate("");
      await fetchAlerts();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (alert: RouteAlert) => {
    if (deletingId) return;
    setDeletingId(alert.id);
    try {
      const { data, error } = await supabase
        .from("route_alerts")
        .delete()
        .eq("id", alert.id)
        .eq("user_id", userId)
        .select("id");
      if (error || !data || data.length === 0) {
        logger.warn("RouteAlertsPanel: delete failed:", error?.message);
        toast.error("Couldn't delete that alert. Please try again.");
        return;
      }
      triggerHaptic(6);
      setAlerts((prev) => prev.filter((a) => a.id !== alert.id));
      toast.success("Route alert deleted.");
    } finally {
      setDeletingId(null);
    }
  };

  const inputClass = `w-full min-h-[44px] px-3 rounded-xl text-[13px] font-medium outline-none ${
    isPaper
      ? "bg-white/70 border border-[#2A2420]/40 text-[#2A2420] placeholder:text-[#2A2420]/50"
      : `${cardBg} border ${border} ${isDark ? "placeholder:text-zinc-500 [color-scheme:dark]" : "placeholder:text-zinc-500"}`
  }`;

  return (
    <section
      aria-label="Route alerts"
      data-testid="route-alerts-panel"
      className={`rounded-[20px] ${
        isPaper
          ? "bg-[#FAF8F5] border-2 border-[#2A2420]"
          : `${cardBg} border ${border}`
      }`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => {
          triggerHaptic(6);
          setExpanded((v) => !v);
        }}
        className="w-full min-h-[52px] px-4 flex items-center gap-2.5 text-left cursor-pointer"
      >
        <BellRing
          size={16}
          className={isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}
        />
        <span className="flex-1 text-xs font-black uppercase tracking-wider">
          Route alerts
          {loaded && !loadFailed ? (
            <span className={`ml-2 font-bold normal-case tracking-normal ${isPaper ? "" : mutedText}`}>
              {alerts.length}/{MAX_ACTIVE_ROUTE_ALERTS} active
            </span>
          ) : null}
        </span>
        <ChevronDown
          size={16}
          className={`transition-transform ${expanded ? "rotate-180" : ""} ${isPaper ? "" : mutedText}`}
        />
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-3">
          <p className={`text-xs leading-relaxed ${isPaper ? "" : mutedText}`}>
            No ride for your route yet? Save it privately (up to{" "}
            {MAX_ACTIVE_ROUTE_ALERTS} active) and we&apos;ll send a best-effort
            push if a matching ride is created, or edited to match, for that
            date. Pick a common place where you can — aliases like BZA and
            PNBS are understood — because free-text matching is by wording: a
            differently-worded ride may be missed, and a vague word alone
            (like &quot;station&quot;) won&apos;t match a specific place. Only
            you can see your alerts — they are not posted anywhere, and the
            host is not told who, or how many, were alerted. At most one push
            per host for the same travel date in 24 hours, and if very many
            alerts match one ride only the earliest-set ones are pushed, so
            delivery is best-effort, never guaranteed. Each alert expires
            after its date.
            {!notificationsOn &&
              " Notifications look off on this device: turn them on in Profile or the push can't reach you."}
          </p>

          {loadFailed ? (
            <p className="text-xs font-semibold">
              Couldn&apos;t load your route alerts.{" "}
              <button
                type="button"
                onClick={() => void fetchAlerts()}
                className="underline cursor-pointer"
              >
                Try again
              </button>
            </p>
          ) : (
            <>
              {alerts.length > 0 && (
                <ul className="space-y-2">
                  {alerts.map((alert) => (
                    <li
                      key={alert.id}
                      className={`flex items-center gap-2 px-3 py-2 rounded-xl ${
                        isPaper
                          ? "bg-white/60 border border-[#2A2420]/30"
                          : isDark
                            ? "bg-white/5 border border-white/10"
                            : "bg-black/5 border border-black/10"
                      }`}
                    >
                      <span className="flex-1 min-w-0 text-xs font-bold break-words">
                        {alert.from_location} → {alert.to_location}
                        <span className={`block font-semibold ${isPaper ? "" : mutedText}`}>
                          {formatShortDate(alert.travel_date)}
                        </span>
                      </span>
                      <button
                        type="button"
                        aria-label={`Delete alert ${alert.from_location} to ${alert.to_location}`}
                        disabled={deletingId === alert.id}
                        onClick={() => void handleDelete(alert)}
                        className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-zinc-400 hover:text-red-400 active:scale-90 transition-transform cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        <Trash2 size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {atCap ? (
                <p className={`text-xs font-semibold ${isPaper ? "" : mutedText}`}>
                  You have {MAX_ACTIVE_ROUTE_ALERTS} active alerts — delete one
                  above to add another.
                </p>
              ) : (
                <div className="space-y-2">
                  <AlertPlaceField
                    label="From"
                    inputLabel="Alert starting point"
                    value={from}
                    onChange={setFrom}
                    placeholder="From (e.g. VIT-AP Campus)"
                    inputClass={inputClass}
                    isDark={Boolean(isDark)}
                    isPaper={Boolean(isPaper)}
                  />
                  <AlertPlaceField
                    label="To"
                    inputLabel="Alert destination"
                    value={to}
                    onChange={setTo}
                    placeholder="To (e.g. Vijayawada Railway Station, or BZA)"
                    inputClass={inputClass}
                    isDark={Boolean(isDark)}
                    isPaper={Boolean(isPaper)}
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      aria-label="Alert travel date"
                      min={getLocalTodayStr()}
                      max={maxAlertDateStr()}
                      className={`${inputClass} flex-1`}
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreate()}
                      disabled={busy}
                      className={`min-h-[44px] px-4 rounded-xl font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer disabled:opacity-50 shrink-0 ${
                        isPaper
                          ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
                          : isDark
                            ? "bg-[#FFC554] text-black"
                            : "bg-[#881337] text-white"
                      }`}
                    >
                      {busy ? "Saving…" : "Notify me"}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
