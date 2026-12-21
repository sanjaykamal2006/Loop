"use client";

import { logger } from "@/lib/logger";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useLoop } from "@/lib/LoopContext";
import { supabase } from "@/lib/supabase";
import { MessageSquare, ChevronRight, Bus, Plane, Train, Search, X, MapPin } from "lucide-react";
import { AutoRickshawIcon, ScooterIcon, MotorcycleIcon, CarIcon, ShareAutoIcon } from "@/components/ui/VehicleIcons";
import type { Database } from "@/lib/database.types";
import { getProfileDisplayName } from "@/lib/profileNameCache";
import type { RealtimeChannel } from "@supabase/supabase-js";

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

function formatMessageTime(iso?: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}

function getDestinationIcon(dest: string, vehicleType?: string | null) {
  if (vehicleType === "auto") {
    return <AutoRickshawIcon size={18} strokeWidth={2.2} />;
  }
  if (vehicleType === "share_auto") {
    return <ShareAutoIcon size={18} strokeWidth={2.2} />;
  }
  if (vehicleType === "scooter") {
    return <ScooterIcon size={18} strokeWidth={2.2} />;
  }
  if (vehicleType === "bike") {
    return <MotorcycleIcon size={18} strokeWidth={2.2} />;
  }
  const lower = (dest || "").toLowerCase();
  if (lower.includes("bus") || lower.includes("pnbs") || lower.includes("stand")) {
    return <Bus size={18} strokeWidth={2.2} />;
  }
  if (lower.includes("airport") || lower.includes("rgia") || lower.includes("vga") || lower.includes("flight")) {
    return <Plane size={18} strokeWidth={2.2} />;
  }
  if (lower.includes("station") || lower.includes("railway") || lower.includes("train") || lower.includes("bza") || lower.includes("gnt")) {
    return <Train size={18} strokeWidth={2.2} />;
  }
  return <CarIcon size={18} strokeWidth={2.2} />;
}

interface RecentMsgData {
  /** Message id, so a realtime DELETE can purge exactly this preview. */
  id?: string;
  content: string;
  created_at: string;
  user_id?: string;
  sender_name?: string;
}

function formatRecentMessagePreview(msg?: RecentMsgData, currentUserId?: string): { isLocation: boolean; text: string } {
  if (!msg?.content) return { isLocation: false, text: "" };
  const content = msg.content;
  const isLocation =
    content.includes("maps.google.com") ||
    content.includes("maps.apple.com") ||
    content.startsWith("\u{1F4CD}") ||
    content.startsWith("Location shared:") ||
    content.includes("My Spot:");

  if (isLocation) {
    if (msg.user_id && currentUserId && msg.user_id === currentUserId) {
      return { isLocation: true, text: "Location shared by You" };
    }
    const name = msg.sender_name?.trim();
    return { isLocation: true, text: name ? `Location shared by ${name}` : "Location shared" };
  }

  return { isLocation: false, text: content.replace(/^[\u{1F4CD}\s]+/u, "") };
}

export default function ChatListView() {
  const {
    session,
    profile,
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
        .select("id, loop_id, content, created_at, user_id, profiles:user_id(display_name)")
        .in("loop_id", loopIds)
        .order("created_at", { ascending: false })
        .limit(fetchLimit);

      interface RecentMsgQueryRow {
        id?: string;
        loop_id: string | null;
        content: string;
        created_at: string | null;
        user_id: string | null;
        profiles?: { display_name: string | null } | { display_name: string | null }[] | null;
      }

      let list: RecentMsgQueryRow[] | null = data as unknown as RecentMsgQueryRow[] | null;
      if (error || !data) {
        const fallback = await supabase
          .from("messages")
          .select("id, loop_id, content, created_at, user_id")
          .in("loop_id", loopIds)
          .order("created_at", { ascending: false })
          .limit(fetchLimit);
        list = fallback.data as RecentMsgQueryRow[] | null;
      }

      if (list) {
        const missingUserIds = list
          .filter((m) => {
            const prof = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
            return !prof?.display_name && m.user_id;
          })
          .map((m) => m.user_id as string);

        const profileNameMap: Record<string, string> = {};
        if (missingUserIds.length > 0) {
          const { data: profs } = await supabase
            .from("profiles")
            .select("id, display_name")
            .in("id", Array.from(new Set(missingUserIds)));
          if (profs) {
            profs.forEach((p) => {
              if (p.id && p.display_name) profileNameMap[p.id] = p.display_name;
            });
          }
        }

        const msgMap: Record<string, RecentMsgData> = {};
        for (const m of list) {
          if (!m.loop_id) continue;
          if (!msgMap[m.loop_id]) {
            const joinedProfiles = m.profiles;
            const joinedName = Array.isArray(joinedProfiles)
              ? joinedProfiles[0]?.display_name
              : joinedProfiles?.display_name;
            const senderName = joinedName || (m.user_id ? profileNameMap[m.user_id] : "") || "";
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

  // Latest-fetch refs: keep the realtime subscription alive across re-renders.
  // fetchRecentMessages previously regenerated on every recentMessages update,
  // which tore down and reconnected this channel per message (missed events).
  // Only the account/cache key may re-subscribe.
  const fetchRecentMessagesRef = useRef(fetchRecentMessages);
  useEffect(() => {
    fetchRecentMessagesRef.current = fetchRecentMessages;
  }, [fetchRecentMessages]);

  const sessionRef = useRef(session);
  const profileRef = useRef(profile);
  useEffect(() => {
    sessionRef.current = session;
    profileRef.current = profile;
  }, [session, profile]);

  // Previews need one refetch whenever the joined-loop membership actually
  // changes (rare) — not on every render (which used to churn the channel).
  const joinedLoopsKey = userJoinedLoops.join(",");
  useEffect(() => {
    fetchRecentMessagesRef.current();
  }, [joinedLoopsKey, recentMessagesCacheKey, session?.user?.id]);

  useEffect(() => {
    fetchRecentMessagesRef.current();

    let channel: RealtimeChannel | null = null;

    const subscribeChannel = () => {
      if (channel) return;
      channel = supabase
        .channel("chat-list-recent-messages")
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "messages" },
          async (payload) => {
            const msg = payload.new as Partial<Database['public']['Tables']['messages']['Row']>;
            const loopId = msg.loop_id;
            if (!loopId || !msg.content) return;

            const currentUserId = sessionRef.current?.user?.id;
            const isMe = Boolean(currentUserId) && msg.user_id === currentUserId;

            // Decorate the sender name ONCE before painting — a single state
            // update + a single localStorage write per event (was: two paints
            // and two or three identical writes per message).
            let senderName = isMe ? (profileRef.current?.display_name || "You") : "";
            if (!isMe && msg.user_id) {
              // Shared TTL cache — the unread handler (useLoopDirectory) may
              // have just fetched the same sender profile for this event.
              senderName = (await getProfileDisplayName(msg.user_id)) || "";
            }

            setRecentMessages((prev) => {
              // Drop late/out-of-order events older than the preview we hold.
              const cur = prev[loopId];
              const incomingAt = new Date(msg.created_at || 0).getTime();
              if (cur && cur.created_at && new Date(cur.created_at).getTime() > incomingAt) return prev;
              const next = {
                ...prev,
                [loopId]: {
                  id: msg.id,
                  content: msg.content || "",
                  created_at: msg.created_at || "",
                  user_id: msg.user_id || "",
                  sender_name: senderName,
                },
              };
              if (typeof window !== "undefined" && recentMessagesCacheKey) {
                try {
                  localStorage.setItem(recentMessagesCacheKey, JSON.stringify(next));
                } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); }
              }
              return next;
            });
          }
        )
        .on(
          "postgres_changes",
          { event: "DELETE", schema: "public", table: "messages" },
          (payload) => {
            // Deleted preview message must not linger in the list or its
            // localStorage cache. Purge it if it is the preview we hold,
            // then force a refetch so the previous message (if any)
            // becomes the preview.
            const deletedId = (payload.old as { id?: string } | null)?.id;
            if (deletedId) {
              setRecentMessages((prev) => {
                const entry = Object.entries(prev).find(([, v]) => v.id === deletedId);
                if (!entry) return prev;
                const next = { ...prev };
                delete next[entry[0]];
                if (typeof window !== "undefined" && recentMessagesCacheKey) {
                  try {
                    localStorage.setItem(recentMessagesCacheKey, JSON.stringify(next));
                  } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); }
                }
                return next;
              });
            }
            void fetchRecentMessagesRef.current(true);
          }
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "messages" },
          (payload) => {
            const msg = payload.new as Partial<Database['public']['Tables']['messages']['Row']>;
            if (!msg.id || !msg.loop_id) return;
            setRecentMessages((prev) => {
              const cur = prev[msg.loop_id as string];
              if (!cur || cur.id !== msg.id) return prev;
              const next = {
                ...prev,
                [msg.loop_id as string]: { ...cur, content: msg.content || "" },
              };
              if (typeof window !== "undefined" && recentMessagesCacheKey) {
                try {
                  localStorage.setItem(recentMessagesCacheKey, JSON.stringify(next));
                } catch (err) { logger.error("src/components/sections/ChatListView.tsx: swallowed non-fatal error", err); }
              }
              return next;
            });
          }
        )
        .subscribe();
    };

    const unsubscribeChannel = () => {
      if (channel) {
        supabase.removeChannel(channel);
        channel = null;
      }
    };

    if (typeof document === "undefined" || document.visibilityState === "visible") {
      subscribeChannel();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        unsubscribeChannel();
      } else if (document.visibilityState === "visible") {
        subscribeChannel();
        fetchRecentMessagesRef.current();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unsubscribeChannel();
    };
  }, [session?.user?.id, recentMessagesCacheKey]);

  const filteredLoops = joinedLoops.filter((loop) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const recent = recentMessages[loop.id];
    const previewText = recent ? formatRecentMessagePreview(recent, session?.user?.id).text.toLowerCase() : "";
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
              : "bg-[#881337] text-white shadow-lg shadow-[#881337]/20"
          } font-black text-xs uppercase tracking-wider active:scale-95 hover:brightness-105 transition-all cursor-pointer`}
        >
          Explore Campus Rides
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2 pt-1">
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
              isDark ? "focus:border-[#FFC554]" : "focus:border-[#881337]"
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
        /* Compact Chat Cards */
        filteredLoops.map((loop, idx) => {
        const isUnread = unreadLoopIds?.includes(loop.id);
        const latestMsg = recentMessages[loop.id];

        return (
          <div
            key={loop.id}
            style={{ "--stagger-delay": `${Math.min(idx, 8) * 45}ms` } as React.CSSProperties}
            onClick={() => {
              if (isUnread) markLoopAsRead(loop.id);
              setSelectedLoop(loop);
              setChatSource("chat-list");
              setView("chat");
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (isUnread) markLoopAsRead(loop.id);
                setSelectedLoop(loop);
                setChatSource("chat-list");
                setView("chat");
              }
            }}
            className={`p-3 px-3.5 rounded-[20px] transition-all duration-150 cursor-pointer active:scale-[0.965] animate-card-enter ${
              isPaper
                ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                : isDark
                ? "bg-[#121214] border border-white/10 hover:border-white/20"
                : "bg-white border border-black/[0.08] shadow-[0_2px_10px_rgba(0,0,0,0.02)]"
            } ${isUnread ? (isPaper ? "ring-2 ring-[#FFC554]" : isDark ? "ring-1 ring-[#FFC554]/60" : "ring-1 ring-[#881337]/60") : ""}`}
          >
            {/* Top Row: Icon + Destination + Time + Chevron */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                {/* Destination Icon Badge (Compact w-9 h-9) */}
                <div
                  className={`w-9 h-9 rounded-[14px] flex items-center justify-center shrink-0 transition-colors ${
                    isDark
                      ? "bg-[#281c08] text-[#FFC554] border border-[#FFC554]/20"
                      : "bg-[#881337]/10 text-[#881337] border border-[#881337]/20"
                  }`}
                >
                  {getDestinationIcon(loop.destination, loop.vehicle_type)}
                </div>

                {/* Destination & Time */}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h3 className="font-black text-xs sm:text-[13px] uppercase tracking-tight leading-snug break-words">
                      {loop.destination}
                    </h3>
                    {isUnread && (
                      <span className={`w-1.5 h-1.5 rounded-full ${isDark ? "bg-[#FFC554]" : "bg-[#881337]"} animate-pulse shrink-0`} />
                    )}
                  </div>
                  <p className={`text-[10px] font-medium ${mutedText} mt-0.5`}>
                    {formatDepartureDate(loop.departure_time)}
                  </p>
                </div>
              </div>

              {/* Chevron */}
              <ChevronRight size={16} className="opacity-40 shrink-0 ml-2" />
            </div>

            {/* ONLY render recent message if an actual message exists */}
            {latestMsg?.content && (
              <>
                {/* Subtle Divider Line */}
                <div
                  className={`border-t ${
                    isDark ? "border-white/[0.06]" : "border-black/[0.05]"
                  } my-2 pt-1.5`}
                />

                {/* Bottom Row: Actual Recent message + real timestamp */}
                <div>
                  <span className={`text-[9px] font-medium ${mutedText} block mb-0.5`}>
                    Recent message
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-bold truncate opacity-90 flex items-center">
                      {(() => {
                        const preview = formatRecentMessagePreview(latestMsg, session?.user?.id);
                        return (
                          <>
                            {preview.isLocation && (
                              <MapPin size={11} className={`inline mr-1 shrink-0 ${isDark ? "text-[#FFC554]" : "text-[#881337]"}`} />
                            )}
                            <span className="truncate">{preview.text}</span>
                          </>
                        );
                      })()}
                    </p>
                    <span className={`text-[10px] font-medium ${mutedText} shrink-0 ml-2`}>
                      {formatMessageTime(latestMsg.created_at)}
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>
        );
      })
    )}
  </div>
  );
}
