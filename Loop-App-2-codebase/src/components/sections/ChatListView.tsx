"use client";

import { logger } from "@/lib/logger";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import {
  MessageSquare,
  BusFront,
  Plane,
  TrainFront,
  Building2,
  Flag,
  GraduationCap,
  Landmark,
  Search,
  X,
  MapPin,
} from "lucide-react";
import { fetchDisplayProfiles } from "@/lib/loopDisplay";
import { startVisibilityPolling } from "@/lib/polling";

/**
 * Chat-list preview poll cadence (chat-only realtime): previews used
 * to update over a realtime channel, which held a socket for anyone
 * sitting on this screen. Now one messages query (+ cached sender
 * profiles) every 25s + 0–5s jitter while visible — a new preview
 * lands within 30s worst case, instantly on return-to-tab/focus,
 * and the unread dot (directory poll, same cadence) plus push cover
 * the "something arrived" signal. Deleted/edited previews reconcile
 * on the same tick: fetchRecentMessages adopts a complete page
 * wholesale, so a deleted preview cannot linger past one poll.
 */
export const CHAT_LIST_POLL_MS = 25_000;
export const CHAT_LIST_POLL_JITTER_MS = 5_000;

function formatDepartureDate(departureIso: string): string {
  try {
    const d = new Date(departureIso);
    const now = new Date();
    const isToday =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();

    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow =
      d.getDate() === tomorrow.getDate() &&
      d.getMonth() === tomorrow.getMonth() &&
      d.getFullYear() === tomorrow.getFullYear();

    const timeStr = d.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });

    if (isToday) return `Today • ${timeStr}`;
    if (isTomorrow) return `Tomorrow • ${timeStr}`;
    const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${dateStr} • ${timeStr}`;
  } catch {
    return "Upcoming";
  }
}

/**
 * Tear-off calendar parts for the departure: gold month band, big day
 * number, and a compact time ("8 AM", "9:30 AM" — minutes only when
 * they are not :00). Invalid dates degrade to a neutral stub rather
 * than inventing a date.
 */
function calendarParts(departureIso: string): { month: string; day: string; time: string } {
  const d = new Date(departureIso);
  if (Number.isNaN(d.getTime())) return { month: "TBD", day: "–", time: "" };
  const month = d.toLocaleDateString("en-US", { month: "short" }).toUpperCase();
  const hours24 = d.getHours();
  const hour12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = d.getMinutes();
  const time = `${hour12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""} ${hours24 < 12 ? "AM" : "PM"}`;
  return { month, day: String(d.getDate()), time };
}

type DestinationIconKind = "train" | "bus" | "airport" | "mall" | "campus" | "secretariat" | "flag";

/**
 * The stub's left icon says where the ride is going (not the vehicle):
 * train / bus / plane / mall building / campus cap / secretariat
 * landmark, with a flag for everywhere else (city hubs, towns).
 */
function destinationIconKind(dest: string): DestinationIconKind {
  const lower = (dest || "").toLowerCase();
  if (lower.includes("airport") || lower.includes("vga") || lower.includes("flight")) return "airport";
  if (
    lower.includes("station") ||
    lower.includes("railway") ||
    lower.includes("train") ||
    lower.includes("bza") ||
    lower.includes("gnt")
  ) {
    return "train";
  }
  if (lower.includes("bus") || lower.includes("pnbs")) return "bus";
  if (lower.includes("mall") || lower.includes("pvp") || lower.includes("trendset")) return "mall";
  if (
    lower.includes("campus") ||
    lower.includes("vit") ||
    lower.includes("university") ||
    lower.includes("college")
  ) {
    return "campus";
  }
  if (lower.includes("secretariat")) return "secretariat";
  return "flag";
}

function DestinationIcon({ dest }: { dest: string }) {
  const kind = destinationIconKind(dest);
  const props = { size: 34, strokeWidth: 1.7, "aria-hidden": true } as const;
  switch (kind) {
    case "train":
      return <TrainFront {...props} />;
    case "bus":
      return <BusFront {...props} />;
    case "airport":
      return <Plane {...props} />;
    case "mall":
      return <Building2 {...props} />;
    case "campus":
      return <GraduationCap {...props} />;
    case "secretariat":
      return <Landmark {...props} />;
    default:
      return <Flag {...props} />;
  }
}

/**
 * Ticket-stub edge: a bigger semicircular "bite" at mid-height on
 * each side plus micro-serrations (small scallops) running down both
 * edges, cut out with an intersected mask so the page background
 * shows through the perforation. The press glow lives on the wrapper
 * (drop-shadow follows this masked alpha), so it is not clipped here.
 */
const STUB_MASK: React.CSSProperties = {
  maskImage: [
    "radial-gradient(circle 9px at 0 50%, transparent 8px, #000 9px)",
    "radial-gradient(circle 9px at 100% 50%, transparent 8px, #000 9px)",
    "radial-gradient(circle 3.4px at 0 7px, transparent 2.8px, #000 3.4px)",
    "radial-gradient(circle 3.4px at 100% 7px, transparent 2.8px, #000 3.4px)",
  ].join(", "),
  maskSize: "100% 100%, 100% 100%, 100% 14px, 100% 14px",
  maskRepeat: "no-repeat, no-repeat, repeat-y, repeat-y",
  maskComposite: "intersect",
  WebkitMaskImage: [
    "radial-gradient(circle 9px at 0 50%, transparent 8px, #000 9px)",
    "radial-gradient(circle 9px at 100% 50%, transparent 8px, #000 9px)",
    "radial-gradient(circle 3.4px at 0 7px, transparent 2.8px, #000 3.4px)",
    "radial-gradient(circle 3.4px at 100% 7px, transparent 2.8px, #000 3.4px)",
  ].join(", "),
  WebkitMaskSize: "100% 100%, 100% 100%, 100% 14px, 100% 14px",
  WebkitMaskRepeat: "no-repeat, no-repeat, repeat-y, repeat-y",
  WebkitMaskComposite: "source-in",
};

interface RecentMsgData {
  /** Message id of the previewed message. */
  id?: string;
  content: string;
  created_at: string;
  user_id?: string;
  sender_name?: string;
}

/**
 * One-line stub preview, real data only: "FirstName: message" for a
 * member, "You: message" for your own, "FirstName: Shared a location"
 * for a location pin (never the raw maps URL), and an honest
 * "No messages yet" when the chat is empty. An unknown sender name
 * drops the prefix instead of inventing one.
 */
function formatRecentMessagePreview(
  msg?: RecentMsgData,
  currentUserId?: string
): { isLocation: boolean; hasMessage: boolean; text: string } {
  if (!msg?.content) return { isLocation: false, hasMessage: false, text: "No messages yet" };
  const content = msg.content;
  const isLocation =
    content.includes("maps.google.com") ||
    content.includes("maps.apple.com") ||
    content.startsWith("\u{1F4CD}") ||
    content.startsWith("Location shared:") ||
    content.includes("My Spot:");

  const isOwn = Boolean(msg.user_id && currentUserId && msg.user_id === currentUserId);
  const firstName = msg.sender_name?.trim().split(/\s+/)[0] || "";
  const who = isOwn ? "You" : firstName;

  if (isLocation) {
    return {
      isLocation: true,
      hasMessage: true,
      text: who ? `${who}: Shared a location` : "Shared a location",
    };
  }

  const clean = content.replace(/^[\u{1F4CD}\s]+/u, "").replace(/\s+/g, " ").trim();
  return {
    isLocation: false,
    hasMessage: true,
    text: who ? `${who}: ${clean}` : clean,
  };
}

export default function ChatListView() {
  const {
    session,
    chatLoops,
    userJoinedLoops,
    setSelectedLoop,
    setView,
    theme,
    setChatSource,
    unreadLoopIds,
    markLoopAsRead,
    isChatSearchOpen,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText } = theme;

  const [searchQuery, setSearchQuery] = useState("");
  // Per-user cache key: recent messages must never be readable by a different
  // account that shares the same device/browser profile.
  const recentMessagesCacheKey = session?.user?.id
    ? `loop_recent_messages_cache_${session.user.id}`
    : null;

  const [recentMessages, setRecentMessages] = useState<Record<string, RecentMsgData>>(() => {
    if (typeof window !== "undefined" && recentMessagesCacheKey) {
      try {
        const cached = localStorage.getItem(recentMessagesCacheKey);
        if (cached) return JSON.parse(cached);
      } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); }
    }
    return {};
  });

  const recentMessagesRef = useRef(recentMessages);
  useEffect(() => {
    recentMessagesRef.current = recentMessages;
  }, [recentMessages]);

  // chatLoops unions feed rides with separately fetched joined rides, so
  // chats survive feed pagination and the 2h departure window.
  const joinedLoops = chatLoops;

  const lastFetchRecentTimeRef = React.useRef<number>(0);
  const isFetchingRecentRef = React.useRef<boolean>(false);

  // Fetch the latest real message for joined loops with sender profile (SWR 15s cache)
  const fetchRecentMessages = useCallback(async (force = false) => {
    if (userJoinedLoops.length === 0) return;
    const now = Date.now();
    if (!force && now - lastFetchRecentTimeRef.current < 15000 && Object.keys(recentMessagesRef.current).length > 0) {
      return;
    }
    if (isFetchingRecentRef.current) return;
    isFetchingRecentRef.current = true;
    lastFetchRecentTimeRef.current = now;

    const loopIds = userJoinedLoops;

    try {
      const fetchLimit = Math.min(Math.max(loopIds.length * 5, 20), 50);
      const { data, error } = await supabase
        .from("messages")
        .select("id, loop_id, content, created_at, user_id")
        .in("loop_id", loopIds)
        .order("created_at", { ascending: false })
        .limit(fetchLimit);

      interface RecentMsgQueryRow {
        id?: string;
        loop_id: string | null;
        content: string;
        created_at: string | null;
        user_id: string | null;
      }

      const list: RecentMsgQueryRow[] | null = error
        ? null
        : (data as unknown as RecentMsgQueryRow[] | null);

      if (list) {
        // Sender names via display RPC (profiles table is self-only).
        const senderIds = list.map((m) => m.user_id).filter(Boolean) as string[];
        const displayProfiles = await fetchDisplayProfiles(senderIds);
        const profileNameMap: Record<string, string> = {};
        displayProfiles.forEach((p, id) => {
          if (p.display_name) profileNameMap[id] = p.display_name;
        });

        const msgMap: Record<string, RecentMsgData> = {};
        for (const m of list) {
          if (!m.loop_id) continue;
          if (!msgMap[m.loop_id]) {
            const senderName = (m.user_id ? profileNameMap[m.user_id] : "") || "";
            msgMap[m.loop_id] = {
              id: m.id,
              content: m.content,
              created_at: m.created_at || "",
              user_id: m.user_id || "",
              sender_name: senderName,
            };
          }
        }
        // A short page is the complete recent set: adopt it wholesale so
        // previews of deleted messages (location pins included) vanish
        // instead of lingering in state + localStorage. A full page may
        // be truncated, so loops absent from it keep their old preview.
        const complete = list.length < fetchLimit;
        const nextMap = complete
          ? msgMap
          : { ...recentMessagesRef.current, ...msgMap };
        setRecentMessages(nextMap);
        if (typeof window !== "undefined" && recentMessagesCacheKey) {
          try {
            localStorage.setItem(recentMessagesCacheKey, JSON.stringify(nextMap));
          } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); }
        }
      }
    } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); } finally {
      isFetchingRecentRef.current = false;
    }
  }, [userJoinedLoops, recentMessagesCacheKey]);

  // Latest-fetch ref: the poller below must not restart its cadence
  // every time fetchRecentMessages identity changes (joined loops,
  // cache key). It always calls the newest fetch through this ref.
  const fetchRecentMessagesRef = useRef(fetchRecentMessages);
  useEffect(() => {
    fetchRecentMessagesRef.current = fetchRecentMessages;
  }, [fetchRecentMessages]);

  // Previews need one refetch whenever the joined-loop membership
  // actually changes (rare) — not on every render.
  const joinedLoopsKey = userJoinedLoops.join(",");
  useEffect(() => {
    fetchRecentMessagesRef.current();
  }, [joinedLoopsKey, recentMessagesCacheKey, session?.user?.id]);

  // Poll previews while this screen is mounted (see CHAT_LIST_POLL_MS).
  // Force past the 15s SWR throttle: the poll cadence is the throttle.
  // Paused while hidden; return-to-tab and window focus refresh
  // immediately via the polling helper.
  useEffect(
    () =>
      startVisibilityPolling(() => fetchRecentMessagesRef.current(true), {
        intervalMs: CHAT_LIST_POLL_MS,
        jitterMs: CHAT_LIST_POLL_JITTER_MS,
      }),
    [session?.user?.id, recentMessagesCacheKey]
  );

  const filteredLoops = joinedLoops.filter((loop) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const recent = recentMessages[loop.id];
    const preview = recent ? formatRecentMessagePreview(recent, session?.user?.id) : null;
    // Search matches the destination or the real preview (sender first
    // name included); the "No messages yet" placeholder is not content.
    const previewText = preview?.hasMessage ? preview.text.toLowerCase() : "";
    return loop.destination.toLowerCase().includes(q) || previewText.includes(q);
  });

  if (joinedLoops.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[58vh] text-center px-6 animate-fade-in">
        <div className={`w-16 h-16 rounded-3xl ${
          isPaper
            ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
            : `${cardBg} border ${border} shadow-sm`
        } flex items-center justify-center mb-4`}>
          <MessageSquare size={28} className={isPaper ? "text-[#2A2420]" : mutedText} strokeWidth={1.8} />
        </div>
        <p className="text-sm font-black uppercase tracking-wider">No Active Chats</p>
        <p className={`text-xs ${mutedText} mt-1.5 max-w-[260px] leading-relaxed`}>
          Join or create a loop ride to coordinate with your group in real time.
        </p>
        <button
          onClick={() => setView("home")}
          className={`mt-6 px-6 py-2.5 rounded-full ${
            isPaper
              ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
              : isDark
              ? "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/15"
              : "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/20"
          } font-black text-xs uppercase tracking-wider active:scale-95 hover:brightness-105 transition-all cursor-pointer`}
        >
          Explore Campus Rides
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3.5 pt-1">
      {/* Search Input Bar (Toggled via Header Search Button) */}
      {isChatSearchOpen && (
        <div className="relative animate-fade-in mb-2">
          <Search size={14} className={`absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedText}`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search conversations..."
            className={`w-full h-9 pl-9 pr-9 rounded-[16px] ${cardBg} border ${border} text-xs font-bold outline-none ${
              isDark ? "focus:border-[#FFC554]" : "focus:border-[#8A5A00]"
            } transition-colors`}
            autoFocus
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-white/10 flex items-center justify-center text-[10px]"
            >
              <X size={10} />
            </button>
          )}
        </div>
      )}

      {/* Empty Search State */}
      {filteredLoops.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center px-4 animate-fade-in">
          <div className={`w-12 h-12 rounded-full ${cardBg} border ${border} flex items-center justify-center mb-3`}>
            <Search size={20} className={mutedText} />
          </div>
          <p className="text-sm font-bold">No chats found</p>
          <p className={`text-xs ${mutedText} mt-1 max-w-[220px]`}>
            No conversations match &ldquo;{searchQuery}&rdquo;
          </p>
          <button
            onClick={() => setSearchQuery("")}
            className={`mt-4 px-4 py-1.5 rounded-full ${cardBg} border ${border} text-xs font-bold active:scale-95 transition-transform cursor-pointer`}
          >
            Clear Search
          </button>
        </div>
      ) : (
        /* Ticket-stub chat cards: destination icon stub | perforation |
           destination + one-line preview | tear-off departure calendar.
           The wrapper owns the enter animation + press glow (drop-shadow
           follows the masked stub alpha); the inner card owns the press
           scale, because the enter animation's fill would otherwise
           override :active transforms on the same element. */
        filteredLoops.map((loop, idx) => {
        const isUnread = Boolean(unreadLoopIds?.includes(loop.id));
        const latestMsg = recentMessages[loop.id];
        const preview = formatRecentMessagePreview(latestMsg, session?.user?.id);
        const cal = calendarParts(loop.departure_time);
        const openChat = () => {
          if (isUnread) markLoopAsRead(loop.id);
          setSelectedLoop(loop);
          setChatSource("chat-list");
          setView("chat");
        };

        return (
          <div
            key={loop.id}
            style={{ "--stagger-delay": `${Math.min(idx, 8) * 45}ms` } as React.CSSProperties}
            className="group animate-card-enter transition-[filter] duration-150 active:[filter:drop-shadow(0_0_16px_rgba(255,197,84,0.45))]"
          >
            <div
              onClick={openChat}
              role="button"
              tabIndex={0}
              data-unread={isUnread || undefined}
              aria-label={`${loop.destination}, departs ${formatDepartureDate(loop.departure_time)}${isUnread ? ", unread messages" : ""}. ${preview.text}`}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openChat();
                }
              }}
              style={STUB_MASK}
              className={`relative flex h-[112px] cursor-pointer items-stretch overflow-hidden rounded-[14px] transition-transform duration-150 group-active:scale-[0.98] focus-visible:shadow-[inset_0_0_0_2px_rgba(255,197,84,0.9)] ${
                isPaper
                  ? `border-2 bg-[linear-gradient(160deg,#FDFAF0,#F7EFDB)] text-[#2A2420] ${isUnread ? "border-[#B97E10]" : "border-[#2A2420]"}`
                  : isDark
                  ? `border bg-[linear-gradient(160deg,#26262b,#161619)] text-white ${isUnread ? "border-[#FFC554]/80" : "border-white/[0.14] hover:border-white/25"}`
                  : `border bg-[linear-gradient(160deg,#FFFDF7,#F4EDDD)] text-[#1C1917] ${isUnread ? "border-[#B97E10]" : "border-[#C9B992] hover:border-[#B39F72]"}`
              }`}
            >
              {/* Left stub: destination icon (perforation at ~20%) */}
              <div
                data-destination-icon={destinationIconKind(loop.destination)}
                className={`flex w-[20%] shrink-0 items-center justify-center ${
                  isDark ? "text-[#E9B44C]" : "text-[#8A5A00]"
                }`}
              >
                <DestinationIcon dest={loop.destination} />
              </div>
              <div
                aria-hidden
                className={`absolute inset-y-2 left-[20%] border-l border-dashed ${
                  isPaper
                    ? "border-[#2A2420]/35"
                    : isDark
                    ? "border-white/25"
                    : "border-[#8A5A00]/35"
                }`}
              />

              {/* Centre: destination (2 lines max) + one-line preview */}
              <div className="flex min-w-0 flex-1 flex-col justify-between py-3 pl-3.5 pr-2">
                <h3 className={`line-clamp-2 break-words font-extrabold uppercase leading-[1.18] tracking-[0.01em] ${isPaper ? "text-[14px]" : "text-[15px]"}`}>
                  {loop.destination}
                </h3>
                <p
                  className={`flex min-w-0 items-center gap-1.5 truncate leading-snug ${isPaper ? "text-[11.5px]" : "text-[12.5px]"} ${
                    isUnread
                      ? `font-bold ${isDark ? "text-white" : isPaper ? "text-[#2A2420]" : "text-[#1C1917]"}`
                      : `font-medium ${mutedText}`
                  }`}
                >
                  {isUnread && (
                    <span
                      aria-hidden
                      className={`h-1.5 w-1.5 shrink-0 rounded-full animate-pulse ${isDark ? "bg-[#FFC554]" : "bg-[#B97E10]"}`}
                    />
                  )}
                  {preview.isLocation && (
                    <MapPin
                      size={12}
                      aria-hidden
                      className={`shrink-0 ${isDark ? "text-[#FFC554]" : "text-[#8A5A00]"}`}
                    />
                  )}
                  <span className="truncate">{preview.text}</span>
                </p>
              </div>

              {/* Right: tear-off departure calendar */}
              <div className="flex shrink-0 items-center py-2.5 pr-3">
                <div
                  aria-hidden
                  className={`relative h-[90px] w-[68px] ${isUnread ? "brightness-110" : ""}`}
                >
                  {/* Binding rings */}
                  <span
                    className={`absolute -top-[5px] left-[14px] z-10 h-[13px] w-[5px] rounded-full border-2 ${
                      isDark ? "border-zinc-300 bg-[#161619]" : "border-zinc-500 bg-[#FFFDF7]"
                    }`}
                  />
                  <span
                    className={`absolute -top-[5px] right-[14px] z-10 h-[13px] w-[5px] rounded-full border-2 ${
                      isDark ? "border-zinc-300 bg-[#161619]" : "border-zinc-500 bg-[#FFFDF7]"
                    }`}
                  />
                  <div
                    className={`flex h-full flex-col overflow-hidden rounded-[10px] ${
                      isPaper
                        ? `border-2 bg-[#FFFDF4] ${isUnread ? "border-[#B97E10] shadow-[0_0_0_2px_rgba(255,197,84,0.55)]" : "border-[#2A2420]"}`
                        : isDark
                        ? `border bg-[#101012] ${isUnread ? "border-[#FFC554] shadow-[0_0_12px_rgba(255,197,84,0.35)]" : "border-[#E9B44C]/50"}`
                        : `border bg-[#FFFDF7] ${isUnread ? "border-[#B97E10] shadow-[0_0_10px_rgba(255,197,84,0.5)]" : "border-[#C9A44C]/70"}`
                    }`}
                  >
                    <div
                      className={`flex h-[21px] shrink-0 items-center justify-center text-[10.5px] font-black tracking-[0.14em] ${
                        isUnread ? "bg-[#FFC554] text-black" : "bg-[#D9A441] text-[#241A05]"
                      }`}
                    >
                      {cal.month}
                    </div>
                    <div
                      className={`flex flex-1 items-center justify-center text-[30px] font-black leading-none ${
                        isDark ? "text-[#F3C969]" : "text-[#1C1917]"
                      }`}
                    >
                      {cal.day}
                    </div>
                    <div
                      className={`mx-1.5 border-t border-dashed ${
                        isDark ? "border-[#E9B44C]/40" : "border-[#8A5A00]/40"
                      }`}
                    />
                    <div
                      className={`flex h-[20px] shrink-0 items-center justify-center text-[11px] font-bold tracking-wide ${
                        isDark ? "text-[#F3C969]" : "text-[#8A5A00]"
                      }`}
                    >
                      {cal.time}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })
    )}
  </div>
  );
}
