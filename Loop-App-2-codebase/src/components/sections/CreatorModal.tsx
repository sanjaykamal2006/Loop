"use client";

import React, { useState } from "react";
import { useLoop } from "@/lib/LoopContext";
import { 
  X, 
  Code2, 
  Github, 
  Linkedin, 
  Instagram, 
  Mail, 
  ArrowUpRight, 
  Copy, 
  Check 
} from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";

// Smart App Opener Direct Links Configuration
export const CREATOR_LINKS = {
  github: {
    title: "GitHub",
    handle: "@sanjaykamal2006",
    url: "https://openinapp.link/si31z",
  },
  linkedin: {
    title: "LinkedIn",
    handle: "Sanjay Kamal",
    url: "https://linkedin.openinapp.co/djr8q",
    iconBg: "bg-[#0A66C2]/15",
    iconColor: "text-[#0A66C2]",
  },
  instagram: {
    title: "Instagram",
    handle: "@_an_droid_here_",
    url: "https://insta.openinapp.co/uekq6",
    iconBg: "bg-pink-500/15",
    iconColor: "text-pink-400",
  },
  email: {
    title: "Email",
    handle: "loopdeveloper8@gmail.com",
    url: "mailto:loopdeveloper8@gmail.com",
    iconBg: "bg-emerald-500/15",
    iconColor: "text-emerald-400",
  },
};

export default function CreatorModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { theme } = useLoop();
  const { isDark, isPaper, mutedText, accentText, modalBackdrop } = theme;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const modalRef = useModalA11y(isOpen, onClose);

  if (!isOpen) return null;

  // GitHub Icon theme-adaptive colors so it's always clearly visible
  const githubIconBg = isPaper
    ? "bg-[#FFC554] border border-[#2A2420]"
    : isDark
    ? "bg-white/10"
    : "bg-zinc-900/10 border border-zinc-900/15";

  const githubIconColor = isPaper
    ? "text-[#2A2420]"
    : isDark
    ? "text-white"
    : "text-zinc-900";

  const cardClasses = isPaper
    ? "p-3 rounded-2xl bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] flex flex-col justify-between text-left relative select-none"
    : `p-3 rounded-2xl ${
        isDark ? "bg-[#121212] hover:bg-[#181818] border-[#27272A]" : "bg-[#FAF8F5] hover:bg-[#F2EFE9] border-[#DFD9CE]"
      } border flex flex-col justify-between text-left relative select-none`;

  const handleCopy = (key: string, textToCopy: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(textToCopy);
      setCopiedKey(key);
      toast.success(`Copied ${textToCopy} to clipboard!`);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handleCardClick = (url: string) => {
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <ModalPortal><div className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}>
      {/* Modal Dialog Card */}
      <div 
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="About the creator"
        className={`w-full max-w-sm ${
          isPaper
            ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420] shadow-[3px_3px_0px_#2A2420]"
            : isDark
            ? "bg-[#000000] border-[#27272A] text-white"
            : "bg-[#FFFFFF] border-[#DFD9CE] text-[#1C1917]"
        } border rounded-[32px] p-5 sm:p-6 flex flex-col relative shadow-2xl overflow-y-auto scrollbar-hide space-y-4`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between pb-3 border-b ${
          isPaper ? "border-[#2A2420]/15" : isDark ? "border-[#27272A]" : "border-[#DFD9CE]"
        } shrink-0`}>
          <div className="flex items-center gap-2">
            <Code2 size={16} className={isPaper ? "text-[#2A2420]" : accentText} />
            <h2 className={`text-xs font-black uppercase tracking-widest ${isPaper ? "text-[#2A2420]" : accentText}`}>
              About Creator
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${
              isPaper
                ? "bg-[#FAF8F5] border border-[#2A2420] text-[#2A2420]"
                : isDark
                ? "bg-white/10 hover:bg-white/15 text-white"
                : "bg-black/5 hover:bg-black/10 text-black"
            } flex items-center justify-center active:scale-90 transition-transform cursor-pointer`}
          >
            <X size={15} />
          </button>
        </div>

        {/* Creator Hero */}
        <div className="flex flex-col items-center text-center space-y-2.5 pt-1">
          {/* Creator Avatar */}
          <div className={`w-28 h-28 rounded-[28px] ${
            isPaper
              ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]"
              : "bg-zinc-900 border-2 border-white/10 shadow-2xl"
          } overflow-hidden shrink-0`}>
            <img 
              src="/creator.jpg" 
              alt="Sanjay Kamal S" 
              className="w-full h-full object-cover select-none" 
            />
          </div>

          {/* Name */}
          <div className="pt-0.5">
            <h3 className="text-xl font-black uppercase tracking-tight">Sanjay Kamal S</h3>
          </div>
        </div>

        {/* Direct Social Channels Grid. Each card has TWO sibling
            actions with unambiguous labels — "Open <channel>" and
            "Copy <channel> handle" — never a button nested inside
            another clickable card. Handles wrap (break-all) instead of
            truncating, so the full email/handle is always readable. */}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          {(
            [
              {
                key: "github",
                ...CREATOR_LINKS.github,
                icon: <Github size={16} />,
                iconClasses: `${githubIconBg} ${githubIconColor}`,
                hoverClasses: isPaper ? "group-hover:text-[#2A2420]" : isDark ? "group-hover:text-[#FFC554]" : "group-hover:text-[#8A5A00]",
                mono: true,
              },
              {
                key: "linkedin",
                ...CREATOR_LINKS.linkedin,
                icon: <Linkedin size={16} />,
                iconClasses: `${isPaper ? "bg-[#0A66C2]/15 border border-[#2A2420]/30" : CREATOR_LINKS.linkedin.iconBg} ${CREATOR_LINKS.linkedin.iconColor}`,
                hoverClasses: "group-hover:text-[#0A66C2]",
                mono: false,
              },
              {
                key: "instagram",
                ...CREATOR_LINKS.instagram,
                icon: <Instagram size={16} />,
                iconClasses: `${isPaper ? "bg-pink-500/15 border border-[#2A2420]/30" : CREATOR_LINKS.instagram.iconBg} ${CREATOR_LINKS.instagram.iconColor}`,
                hoverClasses: "group-hover:text-pink-400",
                mono: true,
              },
              {
                key: "email",
                ...CREATOR_LINKS.email,
                icon: <Mail size={16} />,
                iconClasses: `${isPaper ? "bg-emerald-500/15 border border-[#2A2420]/30" : CREATOR_LINKS.email.iconBg} ${CREATOR_LINKS.email.iconColor}`,
                hoverClasses: "group-hover:text-emerald-400",
                mono: true,
              },
            ] as const
          ).map((channel) => (
            <div key={channel.key} className={`${cardClasses} group`}>
              <div className="flex items-start justify-between gap-1 mb-2">
                <div className={`w-8 h-8 rounded-xl ${channel.iconClasses} flex items-center justify-center shrink-0`}>
                  {channel.icon}
                </div>
                <button
                  type="button"
                  onClick={(e) => handleCopy(channel.key, channel.handle, e)}
                  aria-label={`Copy ${channel.title} handle`}
                  title={`Copy ${channel.title} handle`}
                  className={`w-11 h-11 min-w-[44px] min-h-[44px] -m-1.5 rounded-lg ${
                    isPaper ? "hover:bg-black/5 text-[#2A2420]" : "hover:bg-white/10 text-zinc-400 hover:text-white"
                  } flex items-center justify-center transition-colors cursor-pointer shrink-0`}
                >
                  {copiedKey === channel.key ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleCardClick(channel.url)}
                aria-label={`Open ${channel.title}: ${channel.handle}`}
                className="min-w-0 text-left cursor-pointer"
              >
                <span className={`flex items-center gap-1 text-xs font-black transition-colors ${channel.hoverClasses}`}>
                  {channel.title}
                  <ArrowUpRight size={13} aria-hidden="true" className="shrink-0 text-zinc-400" />
                </span>
                <span className={`block text-[10px] leading-snug font-medium ${mutedText} break-all mt-0.5 ${channel.mono ? "font-mono" : ""}`}>
                  {channel.handle}
                </span>
              </button>
            </div>
          ))}
        </div>

        {/* Footer Close */}
        <div className={`pt-2 border-t ${
          isPaper ? "border-[#2A2420]/15" : isDark ? "border-[#27272A]" : "border-[#DFD9CE]"
        } shrink-0`}>
          <button
            onClick={onClose}
            className={`w-full h-12 ${
              isPaper
                ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105"
                : isDark
                ? "bg-white/10 hover:bg-white/15 text-white"
                : "bg-black/5 hover:bg-black/10 text-zinc-900"
            } font-black text-xs uppercase tracking-wider rounded-2xl active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center`}
          >
            Close
          </button>
        </div>
      </div>
    </div></ModalPortal>
  );
}
