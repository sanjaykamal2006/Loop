"use client";

import React, { useMemo, useState } from "react";
import { BookOpen, ChevronDown, Search, X } from "lucide-react";
import { useLoop } from "@/lib/LoopContext";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";

/**
 * User guide: every feature in simple words, with the honest limits
 * stated where they matter. Each claim here was checked against the
 * code that implements it — do not document a feature that does not
 * exist yet.
 */
export const GUIDE_SECTIONS: { title: string; points: string[] }[] = [
  {
    title: "Create a ride",
    points: [
      "Tap Create, pick From and To (common places or type your own), date, time and seats.",
      "You land in your ride after creating it. Share the link from ride details so others can join.",
      "Host can edit the ride, or plan a return ride from ride details (route reversed for you).",
      "Loop does not take payment. Agree the fare with your co-riders and settle it yourselves.",
    ],
  },
  {
    title: "Join, leave or cancel",
    points: [
      "Open a ride and tap Join. Before joining you see names and photos only.",
      "Joined riders can leave. The host cancels for everyone — joined members get a best-effort push, so also tell them yourself.",
      "Host cancelling within 2 hours of departure with riders joined = 1 warning point. 3 points = a warning.",
      "After departure the host can mark a rider who did not show up (1 warning point, undoable).",
    ],
  },
  {
    title: "Waiting list",
    points: [
      "Ride full? Join the waiting list. You can wait on up to 5 rides.",
      "If a seat opens, the first person waiting gets it held for 15 minutes to claim.",
      "Nobody sees who is waiting.",
    ],
  },
  {
    title: "Chat and location",
    points: [
      "Each ride has a chat for its members. Plan pickup there.",
      "Share location sends a one-time GPS pin as a chat message. It is not live tracking.",
      "Chat closes 1 day after departure (at once if the ride is cancelled). Old messages stay readable.",
    ],
  },
  {
    title: "Phone number sharing",
    points: [
      "Your number is never shown by default.",
      "Tap “Share my number” in ride details. Only members who also share can see yours, and only from 2 hours before departure.",
      "Turn it off any time before that window. After someone has seen your number, Loop cannot un-show it.",
    ],
  },
  {
    title: "Female-only rides",
    points: [
      "Only members who set gender to Female in Profile can see and join these rides.",
      "Honest limit: gender is self-reported and not verified by Loop.",
      "Co-riders see your reg no, gender and bio only in the last 2 days before the ride.",
    ],
  },
  {
    title: "Route alerts",
    points: [
      "No ride for your route yet? Save From, To and date on Home (up to 5 active).",
      "If a matching ride appears, you get a best-effort push. Only you see your alerts; the host is not told.",
      "Pick a common place where you can — free-text routes match by wording, so a differently-worded ride may be missed.",
    ],
  },
  {
    title: "Trusted drivers",
    points: [
      "A shared list of driver names, vehicles and phone numbers added by Loop members. Tap to call.",
      "Honest limit: entries are self-reported by members, not verified by Loop. A listing is not a safety guarantee.",
      "Thumbs-up/down a driver you used. The rating shows only after 5 votes.",
      "Your own private driver contacts stay visible only to you.",
    ],
  },
  {
    title: "Expected fares",
    points: [
      "Member-posted fares for common routes, to help you judge a price. Not official rates.",
      "Add your own from Profile → Expected Fares. You can edit or delete your entries; others cannot.",
    ],
  },
  {
    title: "Report and block",
    points: [
      "You can report only someone who actually travelled with you, after the ride. Reports are private and you can undo yours.",
      "If 5 different co-riders report the same person, Loop warns them. Submitting a report does not guarantee action.",
      "Blocking is secret: they are not notified and cannot confirm it. You stop seeing each other's rides. Unblock in Profile.",
    ],
  },
  {
    title: "SOS and emergency contact",
    points: [
      "Save an emergency contact first — SOS can only message someone you saved.",
      "SOS writes the message for you (ride details + one-time GPS pin if your phone can get one) and opens WhatsApp/SMS.",
      "Honest limit: Loop does not send it or dispatch help. You must press send in WhatsApp/SMS. In immediate danger, call local emergency services first.",
    ],
  },
  {
    title: "Notifications",
    points: [
      "Turn on in Profile for join, cancel and update alerts, chat pings, reminders, route-alert matches and waiting-list offers.",
      "Chat pings are generic — no sender or message text in the notification.",
      "Push is best-effort, never guaranteed. Check the app before your ride.",
    ],
  },
  {
    title: "Your data and deleting",
    points: [
      "Profile → Download my data gives a JSON file of your own data. Keep it private.",
      "Delete Account is in Profile. It asks you to confirm first.",
      "Some safety records (for example reports about you) can be kept in a limited form after deletion — the delete screen explains this before you confirm.",
    ],
  },
];

export default function GuideModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const { theme } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText, modalBackdrop } = theme;
  const [query, setQuery] = useState("");
  const [openTitle, setOpenTitle] = useState<string | null>(
    GUIDE_SECTIONS[0].title
  );
  const modalRef = useModalA11y(isOpen, onClose);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return GUIDE_SECTIONS;
    return GUIDE_SECTIONS.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.points.some((p) => p.toLowerCase().includes(q))
    );
  }, [query]);

  if (!isOpen) return null;

  const accentText = isDark && !isPaper ? "text-[#FFC554]" : "text-[#8A5A00]";

  return (
    <ModalPortal>
      <div
        className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))] animate-fade-in`}
      >
        <div
          ref={modalRef}
          role="dialog"
          aria-modal="true"
          aria-label="How Loop works — user guide"
          className={`w-full max-w-md max-h-[calc(100dvh-2rem)] ${
            isPaper
              ? "bg-[#FBF6E9]"
              : isDark
              ? "bg-[#121214]"
              : "bg-[#FFFFFF]"
          } border ${border} rounded-[32px] p-5 flex flex-col relative shadow-2xl overflow-hidden`}
        >
          <div className="flex items-center justify-between pb-3 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 bg-[#FFC554]/15 ${accentText}`}
              >
                <BookOpen size={18} strokeWidth={2.5} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-black uppercase tracking-tight">
                  How Loop works
                </h2>
                <p className={`text-[11px] font-bold ${mutedText}`}>
                  Every feature, in simple words
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close guide"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${
                isDark && !isPaper ? "bg-white/10" : "bg-black/5"
              } flex items-center justify-center active:scale-90 transition-transform shrink-0 cursor-pointer`}
            >
              <X size={16} />
            </button>
          </div>

          <div
            className={`flex items-center gap-2.5 px-3.5 min-h-[44px] ${
              isDark && !isPaper ? "bg-white/5" : "bg-black/5"
            } border ${border} rounded-2xl shrink-0`}
          >
            <Search size={14} className={mutedText} aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the guide…"
              aria-label="Search the guide"
              className="flex-1 min-w-0 bg-transparent text-[13px] font-bold outline-none placeholder:opacity-70"
            />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-hide pt-3 space-y-2">
            {sections.length === 0 ? (
              <p className={`text-xs font-bold text-center py-8 ${mutedText}`}>
                Nothing in the guide matches “{query.trim()}”. Try another
                word.
              </p>
            ) : (
              sections.map((section) => {
                const open = query.trim()
                  ? true
                  : openTitle === section.title;
                return (
                  <section
                    key={section.title}
                    className={`${cardBg} border ${border} rounded-[20px] overflow-hidden`}
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() =>
                        setOpenTitle(open ? null : section.title)
                      }
                      className="w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 text-left cursor-pointer"
                    >
                      <span className="text-[13px] font-black">
                        {section.title}
                      </span>
                      <ChevronDown
                        size={16}
                        aria-hidden="true"
                        className={`shrink-0 transition-transform ${
                          open ? "rotate-180" : ""
                        } ${mutedText}`}
                      />
                    </button>
                    {open && (
                      <ul className="px-4 pb-3.5 space-y-1.5">
                        {section.points.map((point) => (
                          <li
                            key={point}
                            className="text-xs leading-relaxed font-medium flex gap-2"
                          >
                            <span
                              aria-hidden="true"
                              className={`shrink-0 font-black ${accentText}`}
                            >
                              •
                            </span>
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })
            )}
          </div>

          <div className="pt-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className={`w-full min-h-[44px] ${cardBg} border ${border} rounded-2xl font-black text-xs uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer`}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
