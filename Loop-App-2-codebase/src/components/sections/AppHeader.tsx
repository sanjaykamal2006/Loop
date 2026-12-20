"use client";

import React, { useState, useEffect } from "react";
import { useLoop } from "@/lib/LoopContext";
import { ChevronLeft, Plus, Download, Settings, History, ShieldCheck, Code2, RotateCw, Languages, Search, Coffee, ShieldAlert } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import ThemeSlider from "@/components/ui/ThemeSlider";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export default function AppHeader() {
  const {
    view,
    setView,
    selectedLoop,
    theme,
    setTheme,
    profile,
    fetchLoops,
    fetchUserMemberships,
    chatSource,
    userJoinedLoops,
    activeLoops,
    setShowEmergencyContactModal,
    setShowTermsModal,
    setShowTeluguGuideModal,
    setShowCreatorModal,
    setShowBuyCoffeeModal,
    toggleMessageSearch,
    toggleChatSearch,
  } = useLoop();
  const { isDark, isPaper, border, cardBg } = theme;

  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    // Check if app is already running in standalone mode (installed)
    const isIOSStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    if (window.matchMedia('(display-mode: standalone)').matches || isIOSStandalone) {
      setIsInstalled(true);
    }

    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    } else {
      toast.info("To install: Tap browser menu (⋮ on Android or Share ⎋ on iPhone) -> 'Add to Home Screen'");
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await Promise.all([fetchLoops(true), fetchUserMemberships(true)]);
    toast.success("Rides refreshed!");
    setTimeout(() => setIsRefreshing(false), 500);
  };

  return (
    <header className="px-5 py-4 shrink-0 relative z-50 flex items-center justify-between">
      {view === "home" && (
        <div className="flex items-center justify-between w-full pt-2">
          <div className="flex items-center gap-3">
            <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden ${isDark ? "bg-black" : "bg-white"} shadow-sm`}>
              <img
                src={isDark ? "/header-logo.png" : "/header-logo-light.png"}
                alt="LOOP App Logo"
                width="44"
                height="44"
                className="w-full h-full object-contain"
                loading="eager"
                decoding="async"
              />
            </div>
            <div>
              <h1 className="text-3xl font-black tracking-tighter leading-none">LOOP</h1>
              <p className="text-xs font-medium opacity-50 mt-1">Rides go better in Loop.</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleRefresh}
              aria-label="Refresh rides"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 shadow-sm shrink-0`}
            >
              <RotateCw size={15} className={isRefreshing ? `animate-spin ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}` : "opacity-80"} />
            </button>
            {!isInstalled && (
              <button
                onClick={handleInstallClick}
                aria-label="Install LOOP App"
                className={`min-h-[44px] px-3.5 rounded-full ${
                  isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                    : isDark
                    ? "bg-[#FFC554] text-black"
                    : "bg-[#881337] text-white"
                } font-black text-[10px] uppercase tracking-wider flex items-center gap-1.5 active:scale-95 shadow-md shrink-0`}
              >
                <Download size={13} strokeWidth={2.5} />
                Install App
              </button>
            )}
          </div>
        </div>
      )}
      {(view === "create" || view === "ride-details" || view === "chat") && (
        <div className="flex items-center justify-between w-full pt-2">
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                if (view === "chat") {
                  if (chatSource === "chat-list") {
                    setView("chat-list");
                  } else {
                    setView("ride-details");
                  }
                } else if (view === "ride-details" && (selectedLoop?.status === "ended" || selectedLoop?.status === "cancelled")) {
                  setView("past-loops");
                } else {
                  setView("home");
                }
              }}
              aria-label="Go back"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} flex items-center justify-center ${cardBg} active:scale-90 shadow-sm`}
            >
              <ChevronLeft size={20} />
            </button>
            <h1 className="text-2xl font-bold tracking-tight">
              {view === "create" ? "New Loop" : view === "chat" ? selectedLoop?.destination : (selectedLoop?.status === "ended" || selectedLoop?.status === "cancelled") ? "Archived Ride" : "Ride Details"}
            </h1>
          </div>
          {view === "create" && (
            <button onClick={() => setView("home")} aria-label="Cancel creation" className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center active:scale-90 ${isDark ? "bg-white/5 text-white" : "bg-black/5 text-black"}`}>
              <Plus size={20} className="rotate-45" />
            </button>
          )}
          {view === "chat" && (
            <button
              onClick={toggleMessageSearch}
              aria-label="Search messages"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 transition-transform shadow-sm cursor-pointer`}
            >
              <Search size={18} className="opacity-80" />
            </button>
          )}
        </div>
      )}
      {view === "chat-list" && (
        <div className="flex items-center justify-between w-full pt-2">
          <div>
            <h1 className="text-3xl font-black tracking-tight">Chats</h1>
            <p className="text-xs font-medium opacity-60 mt-0.5">
              Stay in the <span className={`font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>loop</span>
            </p>
          </div>
          <button
            onClick={() => {
              const joinedCount = activeLoops.filter((l) => userJoinedLoops.includes(l.id)).length;
              if (joinedCount === 0) {
                toast.info("No active chats to search yet. Join or create a ride first!");
                return;
              }
              toggleChatSearch();
            }}
            aria-label="Search chats"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 transition-transform shadow-sm`}
          >
            <Search size={18} className="opacity-80" />
          </button>
        </div>
      )}
      {view === "profile" && (
        <div className="flex items-center justify-between w-full pt-2 relative">
          <h1 className="text-3xl font-bold tracking-tight">Profile</h1>
          <div className="relative">
            <button
              onClick={() => setShowSettingsMenu(!showSettingsMenu)}
              aria-label="Open settings menu"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 shadow-sm`}
            >
              <Settings size={18} className={`transition-transform duration-300 ${showSettingsMenu ? `${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"} rotate-90` : ""}`} />
            </button>

            {showSettingsMenu && (
              <>
                {/* Backdrop to dismiss settings dropdown when clicking outside */}
                <div
                  className="fixed inset-0 z-40 bg-transparent"
                  onClick={() => setShowSettingsMenu(false)}
                  aria-hidden="true"
                />

                <div
                  className={`absolute right-0 top-12 w-68 p-2.5 ${cardBg} ${
                    isPaper
                      ? "border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]"
                      : `border ${border} shadow-2xl backdrop-blur-xl`
                  } rounded-2xl z-50 flex flex-col gap-1.5 animate-fade-in`}
                >
                  {/* Theme Appearance 3-Way Slider (Compact) */}
                  <div
                    className={`p-2 rounded-xl border flex flex-col gap-1.5 ${
                      isPaper
                        ? "bg-[#F3EFE6] border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-white/5 border-white/10"
                        : "bg-black/[0.04] border-black/10"
                    }`}
                  >
                    <div className="flex items-center justify-between px-1">
                      <span
                        className={`text-[10px] font-black uppercase tracking-wider ${
                          isPaper ? "text-[#2A2420]" : isDark ? "text-zinc-400" : "text-zinc-600"
                        }`}
                      >
                        Appearance
                      </span>
                      <span
                        className={`text-[10px] font-black uppercase tracking-wider ${
                          isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"
                        }`}
                      >
                        {profile?.theme === "paper" ? "Paper" : profile?.theme === "light" ? "Light" : "Dark"}
                      </span>
                    </div>

                    <ThemeSlider
                      compact={true}
                      currentTheme={profile?.theme || (isPaper ? "paper" : isDark ? "dark" : "light")}
                      onSelectTheme={(nextTheme) => setTheme?.(nextTheme)}
                      isDark={isDark}
                      isPaper={isPaper}
                      className="w-full"
                    />
                  </div>

                  <div
                    className={`h-px w-full my-0.5 ${
                      isPaper ? "bg-[#2A2420]/15" : isDark ? "bg-white/10" : "bg-black/10"
                    }`}
                  />

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setView("past-loops");
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors`}
                  >
                    <History size={15} className="text-purple-400" />
                    <span>Past Loops (History)</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowEmergencyContactModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <ShieldAlert size={15} className="text-red-400" />
                    <span>Emergency Contacts</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowTeluguGuideModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors`}
                  >
                    <Languages size={15} className={isDark ? "text-amber-400" : "text-[#881337]"} />
                    <span>Telugu Auto Phrases</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowCreatorModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <Code2 size={15} className={isDark ? "text-[#FFC554]" : "text-[#881337]"} />
                    <span>About Creator</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowBuyCoffeeModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <Coffee size={15} className={isDark ? "text-[#FFC554]" : "text-[#881337]"} />
                    <span>Buy Creator a Coffee</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowTermsModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <ShieldCheck size={15} className={isDark ? "text-[#FFC554]" : "text-[#881337]"} />
                    <span>Terms & Privacy Policy</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
