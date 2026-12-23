"use client";

import { logger } from "@/lib/logger";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { MessageSquare, Search, X, MapPin } from "lucide-react";
import { fetchDisplayProfiles } from "@/lib/loopDisplay";
import { startVisibilityPolling } from "@/lib/polling";
import { HandDrawnSearch } from "@/components/ui/HandDrawnIcons";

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

/**
 * Solid filled destination glyphs, matched to the owner's reference:
 * a chunky filled train/bus/mall/flag in muted antique gold, with the
 * windows/lights punched out (even-odd holes) so the textured stub
 * shows through — not thin outline icons.
 */
function DestinationIcon({ dest }: { dest: string }) {
  const kind = destinationIconKind(dest);
  const common = {
    width: 37,
    height: 44,
    viewBox: "0 0 48 52",
    fill: "currentColor",
    "aria-hidden": true,
  } as const;
  switch (kind) {
    case "train":
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            d="M13 4h22a7 7 0 0 1 7 7v20a7 7 0 0 1-7 7H13a7 7 0 0 1-7-7V11a7 7 0 0 1 7-7Zm3 7a3 3 0 0 0-3 3v6a3 3 0 0 0 3 3h16a3 3 0 0 0 3-3v-6a3 3 0 0 0-3-3H16Zm-1 21a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 15 32Zm18 0a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 33 32Z"
          />
          <path d="M15.5 39.5h4L12 49H7.5l8-9.5Zm17 0h-4L36 49h4.5l-8-9.5Z" />
          <path d="M14 44.2h20v2.6H14z" />
        </svg>
      );
    case "bus":
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            d="M11 5h26a6 6 0 0 1 6 6v22a6 6 0 0 1-6 6H11a6 6 0 0 1-6-6V11a6 6 0 0 1 6-6Zm1 7a2.5 2.5 0 0 0-2.5 2.5V21a2.5 2.5 0 0 0 2.5 2.5h10V12H12Zm14 0v11.5h10A2.5 2.5 0 0 0 38.5 21v-6.5A2.5 2.5 0 0 0 36 12H26ZM13 34a2.7 2.7 0 1 0 0-5.4A2.7 2.7 0 0 0 13 34Zm22 0a2.7 2.7 0 1 0 0-5.4A2.7 2.7 0 0 0 35 34Z"
          />
          <path d="M10 39h7v6a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-6Zm21 0h7v6a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-6Z" />
        </svg>
      );
    case "airport":
      // Owner's reference silhouette, redrawn as our own path: top-down
      // plane flying to the top-right — rounded nose, swept wings with
      // twin engine bumps on each leading edge, blunt tail fins.
      return (
        <svg width={44} height={44} viewBox="0 0 48 48" fill="currentColor" aria-hidden>
          <path d="M34 14.2 41.8 7.6c1.6-1 3.6-.9 4.4.6.8 1.6-.2 3.6-2 5L36 18.6l-.2 3.8 2.6-1.1.3 2.5-2.8 1.1-.1 3 2.6-1 .2 2.4-2.9 1.2-.5 6.7L32 41.8l-2.8-17.2-13.9 9-1.6 3.2-3.1 4-.2-8-7.2-2.2 2-3.2 8.4.2L23 18.9 9 11.6l5-4.8 7.8 3.1 1.8-1.6 1.6 1.3-1 1.7 3.6 1 1.7-1.5 1.5 1.3-1 1.6Z" />
        </svg>
      );
    case "mall":
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            d="M14 3h20v8h7v36H7V11h7V3Zm4 7v4h4v-4h-4Zm8 0v4h4v-4h-4Zm-14 8v4h4v-4h-4Zm10 0v4h4v-4h-4Zm10 0v4h4v-4h-4ZM12 27v4h4v-4h-4Zm10 0v4h4v-4h-4Zm10 0v4h4v-4h-4ZM19 47V37a5 5 0 0 1 10 0v10h-10Z"
          />
        </svg>
      );
    case "campus":
      return (
        <svg {...common}>
          <path d="M24 8 46 18 24 28 2 18 24 8Z" />
          <path d="M11 23.5V35c0 3.6 5.8 6.5 13 6.5S37 38.6 37 35V23.5L24 29.5 11 23.5Z" />
          <path d="M43 20h3v13h-3z" />
          <circle cx="44.5" cy="36.5" r="3" />
        </svg>
      );
    case "secretariat":
      return (
        <svg {...common}>
          <path d="M24 4 45 15H3L24 4Z" />
          <path d="M6 19h36v4H6zM9 26h5v15H9zM17.5 26h5v15h-5zM26 26h5v15h-5zM34.5 26h5v15h-5zM5 44h38v4H5z" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M10 3h3.5v46H10z" />
          <path d="M13.5 5c6-3.2 11 2.6 17 0 4-1.7 7.5-1.2 11.5.8v17c-4-2-7.5-2.5-11.5-.8-6 2.6-11-3.2-17 0V5Z" />
        </svg>
      );
  }
}

/**
 * Ticket-stub edge, matched to the reference: deep semicircular
 * scallop bites running down both side edges (not tiny serrations),
 * cut out with an intersected mask so the page background shows
 * through. The press glow lives on the wrapper (drop-shadow follows
 * this masked alpha), so it is not clipped here.
 */
const STUB_MASK: React.CSSProperties = {
  maskImage: [
    "radial-gradient(circle 6.5px at 0 10px, transparent 5.9px, #000 6.5px)",
    "radial-gradient(circle 6.5px at 100% 10px, transparent 5.9px, #000 6.5px)",
  ].join(", "),
  maskSize: "100% 20px, 100% 20px",
  maskRepeat: "repeat-y, repeat-y",
  maskComposite: "intersect",
  WebkitMaskImage: [
    "radial-gradient(circle 6.5px at 0 10px, transparent 5.9px, #000 6.5px)",
    "radial-gradient(circle 6.5px at 100% 10px, transparent 5.9px, #000 6.5px)",
  ].join(", "),
  WebkitMaskSize: "100% 20px, 100% 20px",
  WebkitMaskRepeat: "repeat-y, repeat-y",
  WebkitMaskComposite: "source-in",
};

/**
 * Matte grain for the stub surface: fine fractal noise over a warm
 * charcoal gradient with a soft vignette, like the reference's
 * textured boarding-pass stock (never a flat blue-grey fill).
 */
const GRAIN =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.55' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)' opacity='0.55'/%3E%3C/svg%3E\")";

function stubSurface(isDark: boolean, isPaper: boolean): React.CSSProperties {
  const base = isPaper
    ? "linear-gradient(165deg,#FCF7E8 0%,#F6ECD2 55%,#EFE0BC 100%)"
    : isDark
    ? "radial-gradient(120% 150% at 50% 0%,#211F1E 0%,#181716 55%,#111110 100%)"
    : "linear-gradient(165deg,#FFFDF6 0%,#F8F0DC 55%,#F0E3C2 100%)";
  return {
    backgroundImage: `${GRAIN}, ${base}`,
    backgroundSize: "160px 160px, 100% 100%",
    backgroundBlendMode: isDark && !isPaper ? "overlay, normal" : "multiply, normal",
  };
}

/** Reference card typeface: plain bold grotesque, not the display font. */
const STUB_FONT = "'Helvetica Neue', Arial, 'Segoe UI', sans-serif";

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
    <div className="space-y-[14px] pt-1">
      {/* Search bar — same placement/style as Home: always visible
          full-width pill under the header, not hidden behind a
          header icon. */}
      <div className={`relative w-full min-h-[48px] ${cardBg} rounded-full flex items-center px-3.5 gap-2.5 transition-all ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] focus-within:ring-1 focus-within:ring-[#FFC554]"
          : `border ${border} shadow-sm ${
              isDark
                ? "focus-within:border-[#FFC554]/80 focus-within:ring-1 focus-within:ring-[#FFC554]/30"
                : "focus-within:border-[#8A5A00]/80 focus-within:ring-1 focus-within:ring-[#8A5A00]/30"
            }`
      }`}>
        {isPaper ? (
          <HandDrawnSearch size={16} color="#2A2420" className="shrink-0" />
        ) : (
          <Search size={16} className={`${isDark ? "text-sky-400" : "text-sky-700"} shrink-0`} />
        )}
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search chats"
          placeholder="Search conversations..."
          className={`flex-1 min-w-0 bg-transparent text-[13px] font-medium outline-none placeholder:text-xs placeholder:font-normal ${
            isDark ? "placeholder:text-zinc-400" : "placeholder:text-zinc-600"
          }`}
        />
        {searchQuery.trim() && (
          <div className="flex items-center gap-1.5 shrink-0">
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
              isPaper
                ? "text-[#2A2420] bg-[#FFC554] border border-[#2A2420]"
                : isDark
                ? "text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/20"
                : "text-[#8A5A00] bg-[#FFC554]/10 border border-[#8A5A00]/30"
            }`}>
              {filteredLoops.length} shown
            </span>
            <button
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="min-w-[44px] min-h-[44px] -my-2 rounded-full bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white shrink-0 active:scale-90 transition-transform"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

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
            className="group animate-card-enter transition-[filter] duration-150 active:[filter:drop-shadow(0_0_16px_rgba(197,155,67,0.45))]"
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
              style={{ ...STUB_MASK, ...stubSurface(isDark, Boolean(isPaper)), fontFamily: STUB_FONT }}
              className={`relative flex h-[118px] cursor-pointer items-stretch overflow-hidden rounded-[7px] transition-transform duration-150 group-active:scale-[0.98] focus-visible:shadow-[inset_0_0_0_2px_rgba(197,155,67,0.9)] ${
                isPaper
                  ? `border-2 text-[#2A2420] ${isUnread ? "border-[#A97A1F]" : "border-[#2A2420]"}`
                  : isDark
                  ? `border text-[#F5F2EA] ${isUnread ? "border-[#C59B43]/80" : "border-white/[0.13] hover:border-white/25"}`
                  : `border text-[#1C1917] ${isUnread ? "border-[#A97A1F]" : "border-[#C9B992] hover:border-[#B39F72]"}`
              }`}
            >
              {/* Left stub: filled destination icon, perforation at 19% */}
              <div
                data-destination-icon={destinationIconKind(loop.destination)}
                className={`flex w-[19%] shrink-0 items-center justify-center ${
                  isDark && !isPaper ? "text-[#C59B43]" : "text-[#9A6E1E]"
                }`}
              >
                <DestinationIcon dest={loop.destination} />
              </div>
              <div
                aria-hidden
                className="absolute inset-y-0 left-[19%] w-px"
                style={{
                  backgroundImage: `repeating-linear-gradient(to bottom, ${
                    isPaper
                      ? "rgba(42,36,32,0.4)"
                      : isDark
                      ? "rgba(255,255,255,0.32)"
                      : "rgba(138,90,0,0.4)"
                  } 0 5px, transparent 5px 11px)`,
                }}
              />

              {/* Centre: destination wraps 2 lines like the reference,
                  preview sits low with clear air between */}
              <div className="flex min-w-0 flex-1 flex-col justify-between pb-[16px] pl-[19px] pr-2 pt-[18px]">
                <h3 className="line-clamp-2 break-words text-[15.5px] font-bold uppercase leading-[1.3] tracking-[0.005em]">
                  {loop.destination}
                </h3>
                <p
                  className={`flex min-w-0 items-center gap-1.5 truncate text-[13.5px] leading-snug ${
                    isUnread
                      ? `font-bold ${isDark && !isPaper ? "text-white" : "text-[#1C1917]"}`
                      : isDark && !isPaper
                      ? "font-normal text-[#A8A29A]"
                      : `font-normal ${mutedText}`
                  }`}
                >
                  {isUnread && (
                    <span
                      aria-hidden
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#C59B43] animate-pulse"
                    />
                  )}
                  {preview.isLocation && (
                    <MapPin
                      size={12}
                      aria-hidden
                      className={`shrink-0 ${isDark && !isPaper ? "text-[#C59B43]" : "text-[#9A6E1E]"}`}
                    />
                  )}
                  <span className="truncate">{preview.text}</span>
                </p>
              </div>

              {/* Right: tear-off departure calendar, muted antique gold */}
              <div className="flex shrink-0 items-center pr-[13px]">
                <div
                  aria-hidden
                  className={`relative h-[85px] w-[63px] ${isUnread ? "brightness-110" : ""}`}
                >
                  {/* Small silver binding rings */}
                  <span className="absolute -top-[6px] left-[13px] z-10 h-[11px] w-[5px] rounded-full bg-[linear-gradient(90deg,#8E8E8E,#E8E8E8_45%,#9A9A9A)] shadow-[0_1px_2px_rgba(0,0,0,0.6)]" />
                  <span className="absolute -top-[6px] right-[13px] z-10 h-[11px] w-[5px] rounded-full bg-[linear-gradient(90deg,#8E8E8E,#E8E8E8_45%,#9A9A9A)] shadow-[0_1px_2px_rgba(0,0,0,0.6)]" />
                  <div
                    style={{
                      backgroundImage: `${GRAIN}, ${
                        isDark && !isPaper
                          ? "linear-gradient(170deg,#20201E,#141413)"
                          : "linear-gradient(170deg,#FFFDF4,#F7EFDB)"
                      }`,
                      backgroundSize: "160px 160px, 100% 100%",
                      backgroundBlendMode: isDark && !isPaper ? "overlay, normal" : "multiply, normal",
                    }}
                    className={`relative flex h-full flex-col overflow-hidden rounded-[9px] ${
                      isPaper
                        ? `border-2 ${isUnread ? "border-[#A97A1F] shadow-[0_0_0_2px_rgba(197,155,67,0.5)]" : "border-[#2A2420]"}`
                        : isDark
                        ? `border ${isUnread ? "border-[#D8B67E] shadow-[0_0_12px_rgba(197,155,67,0.35)]" : "border-[#8A6A34]"}`
                        : `border ${isUnread ? "border-[#A97A1F] shadow-[0_0_10px_rgba(197,155,67,0.45)]" : "border-[#B08A45]"}`
                    }`}
                  >
                    <div className="flex h-[22px] shrink-0 items-center justify-center bg-[linear-gradient(180deg,#B08A45,#94702F)] text-[11px] font-bold tracking-[0.1em] text-[#1D180D]">
                      {cal.month}
                    </div>
                    <div
                      className={`flex flex-1 items-center justify-center text-[29px] font-bold leading-none ${
                        isDark && !isPaper ? "text-[#D8B67E]" : "text-[#7A5510]"
                      }`}
                    >
                      {cal.day}
                    </div>
                    <div className="relative mx-[7px]">
                      <div
                        className={`border-t border-dashed ${
                          isDark && !isPaper ? "border-[#8A6A34]/70" : "border-[#9A6E1E]/50"
                        }`}
                      />
                      {/* Tear-off side notches */}
                      <span
                        className={`absolute -left-[12px] top-1/2 h-[9px] w-[9px] -translate-y-1/2 rounded-full ${
                          isDark && !isPaper ? "bg-[#1E1E1C]" : "bg-[#F8F0DC]"
                        }`}
                      />
                      <span
                        className={`absolute -right-[12px] top-1/2 h-[9px] w-[9px] -translate-y-1/2 rounded-full ${
                          isDark && !isPaper ? "bg-[#1E1E1C]" : "bg-[#F8F0DC]"
                        }`}
                      />
                    </div>
                    <div
                      className={`flex h-[22px] shrink-0 items-center justify-center text-[11.5px] font-semibold tracking-[0.04em] ${
                        isDark && !isPaper ? "text-[#D3AF6E]" : "text-[#7A5510]"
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
