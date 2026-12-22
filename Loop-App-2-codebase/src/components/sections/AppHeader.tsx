"use client";

import React, { useState, useEffect } from "react";
import { useLoop } from "@/lib/LoopContext";
import { BellRing, BookOpen, ChevronLeft, Download, Settings, History, ShieldCheck, Code2, RotateCw, Languages, Search, Coffee, ShieldAlert, X } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import ThemeSlider from "@/components/ui/ThemeSlider";
import ModalPortal from "@/components/ui/ModalPortal";
import GuideModal from "@/components/sections/GuideModal";
import { downloadMyData } from "@/lib/exportMyData";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import {
  getDeferredInstallPrompt,
  clearDeferredInstallPrompt,
  isAppInstalled,
  subscribeInstallPrompt,
  detectInstallPlatform,
  installInstructions,
} from "@/lib/installPrompt";

/** Home listens for this to open/close its route-alerts panel. */
export const ROUTE_ALERTS_TOGGLE_EVENT = "loop:toggle-route-alerts";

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
    triggerSos,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, modalBackdrop, mutedText } = theme;

  const [isInstalled, setIsInstalled] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showExportConfirm, setShowExportConfirm] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const exportConfirmRef = useModalA11y(showExportConfirm, () =>
    setShowExportConfirm(false)
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const installHelpRef = useModalA11y(showInstallHelp, () => setShowInstallHelp(false));

  useEffect(() => {
    // The prompt itself is captured at module level (installPrompt.ts)
    // from first page load; here we only track installed state.
    const syncInstalled = () => setIsInstalled(isAppInstalled());
    syncInstalled();
    return subscribeInstallPrompt(syncInstalled);
  }, []);

  // Settings menu: Escape closes it (gear toggle, explicit Close button,
  // and outside-click backdrop are the other affordances below).
  useEffect(() => {
    if (!showSettingsMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowSettingsMenu(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [showSettingsMenu]);

  const handleInstallClick = async () => {
    const deferredPrompt = getDeferredInstallPrompt();
    if (!deferredPrompt) {
      // No native prompt on this browser (iOS Safari never offers one,
      // or it was already used/dismissed): show real instructions for
      // this platform instead of a dead button or a fleeting toast.
      setShowInstallHelp(true);
      return;
    }
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      // The event is single-use either way.
      clearDeferredInstallPrompt();
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
        toast.success("LOOP installed — find it on your home screen.");
      } else {
        toast.info("Install dismissed. Tap Install App any time for steps.");
      }
    } catch {
      clearDeferredInstallPrompt();
      setShowInstallHelp(true);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await Promise.all([fetchLoops(true), fetchUserMemberships(true)]);
    toast.success("Rides refreshed!");
    setTimeout(() => setIsRefreshing(false), 500);
  };

  // SOS is a small top icon in the header on every screen that does
  // not already carry its own in-context SOS (ride-details/chat do).
  // Distinct red pill, spaced from neighbours so it is hard to hit by
  // accident and easy to spot on purpose.
  const sosButton = (
    <button
      type="button"
      data-testid="header-sos-btn"
      aria-label="Emergency SOS — message your emergency contact"
      onClick={() => triggerSos?.()}
      className="h-9 min-h-[36px] px-2.5 ml-1 rounded-full bg-red-700/15 border border-red-600/50 text-red-500 text-[10px] font-black uppercase tracking-wider flex items-center gap-1 active:scale-90 transition-transform cursor-pointer shrink-0"
    >
      <ShieldAlert size={13} strokeWidth={2.5} />
      SOS
    </button>
  );
  const iconBtnClass = `w-9 h-9 min-w-[36px] min-h-[36px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 shadow-sm shrink-0 cursor-pointer`;

  const isCompactSosOnly = view === "past-loops" || view === "trusted-vehicles";

  return (
    <>
    <header className={`px-4 sm:px-5 ${isCompactSosOnly ? "pt-3 pb-0" : "py-3"} shrink-0 relative z-50 flex items-center justify-between`}>
      {isCompactSosOnly && (
        // These screens carry their own title/back bar below; the
        // header only keeps SOS reachable at the top.
        <div className="flex items-center justify-end w-full">{sosButton}</div>
      )}
      {view === "home" && (
        <div className="w-full pt-2">
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-11 h-11 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden ${isDark ? "bg-black" : "bg-white"} shadow-sm`}>
              <img
                src={isDark ? "/header-logo.png" : "/header-logo-light.png"}
                alt="LOOP App Logo"
                width="48"
                height="48"
                className="w-full h-full object-contain"
                loading="eager"
                decoding="async"
              />
            </div>
            <h1 className={`${isPaper ? "text-[28px]" : "text-[32px]"} sm:text-4xl font-black tracking-tighter leading-none`}>LOOP</h1>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="route-alerts-toggle-btn"
              aria-label="Route alerts"
              onClick={() => window.dispatchEvent(new CustomEvent(ROUTE_ALERTS_TOGGLE_EVENT))}
              className={iconBtnClass}
            >
              <BellRing size={15} className={isDark && !isPaper ? "text-violet-400" : "text-violet-700"} />
            </button>
            {sosButton}
            <button
              onClick={handleRefresh}
              aria-label="Refresh rides"
              className={iconBtnClass}
            >
              <RotateCw size={15} className={`${isDark && !isPaper ? "text-teal-400" : "text-teal-700"} ${isRefreshing ? "animate-spin" : ""}`} />
            </button>
            {!isInstalled && (
              <button
                onClick={handleInstallClick}
                aria-label="Install LOOP App"
                className={`w-9 h-9 min-w-[36px] min-h-[36px] rounded-full ${
                  isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                    : isDark
                    ? "bg-[#FFC554] text-black"
                    : "bg-[#FFC554] text-black"
                } flex items-center justify-center active:scale-90 shadow-md shrink-0 cursor-pointer`}
              >
                <Download size={15} strokeWidth={2.5} />
              </button>
            )}
          </div>
        </div>
        <p className={`text-[11px] sm:text-xs font-semibold mt-0.5 pl-[54px] sm:pl-[58px] whitespace-nowrap ${mutedText}`}>Rides go better in Loop.</p>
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
            // Back arrow + "New Loop" + small SOS only — no X button
            // (owner reference). Cancel lives at the bottom of the form.
            <div className="flex items-center gap-1.5 shrink-0">
              {sosButton}
            </div>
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
              Stay in the <span className={`font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"}`}>loop</span>
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {sosButton}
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
        </div>
      )}
      {view === "profile" && (
        <div className="flex items-center justify-between w-full pt-2 relative">
          <h1 className="text-3xl font-bold tracking-tight">Profile</h1>
          <div className="flex items-center gap-1.5 shrink-0">
            {sosButton}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowSettingsMenu((open) => !open)}
              aria-label={showSettingsMenu ? "Close settings menu" : "Open settings menu"}
              aria-expanded={showSettingsMenu}
              aria-haspopup="true"
              className={`relative z-50 w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 shadow-sm cursor-pointer`}
            >
              <Settings size={18} className={`transition-transform duration-300 ${showSettingsMenu ? `${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"} rotate-90` : ""}`} />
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
                  role="dialog"
                  aria-label="Settings"
                  className={`absolute right-0 top-12 w-68 max-w-[calc(100vw-2.5rem)] p-2.5 ${cardBg} ${
                    isPaper
                      ? "border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]"
                      : `border ${border} shadow-2xl backdrop-blur-xl`
                  } rounded-2xl z-50 flex flex-col gap-1.5 animate-fade-in`}
                >
                  <div className="flex items-center justify-between px-1 pb-0.5">
                    <span className={`text-[11px] font-black uppercase tracking-wider ${isDark ? "text-zinc-300" : "text-zinc-700"}`}>
                      Settings
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSettingsMenu(false)}
                      aria-label="Close settings"
                      className={`w-11 h-11 min-w-[44px] min-h-[44px] -my-1.5 -mr-1.5 rounded-full flex items-center justify-center active:scale-90 transition-transform cursor-pointer ${isDark ? "hover:bg-white/10 text-zinc-300" : "hover:bg-black/5 text-zinc-700"}`}
                    >
                      <X size={16} />
                    </button>
                  </div>


                  {/* Guide + Download my data first (owner order): top
                      of the gear Settings menu, not the profile card. */}
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowGuide(true);
                    }}
                    aria-label="Open the user guide: how Loop works"
                    className={`flex min-h-[44px] items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <BookOpen size={15} className={isDark && !isPaper ? "text-fuchsia-400" : "text-fuchsia-700"} />
                    <span>How Loop works</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowExportConfirm(true);
                    }}
                    disabled={exportBusy}
                    aria-busy={exportBusy}
                    aria-label="Download my data: JSON of your own data — profile, phone, emergency contacts, rides you hosted, memberships, messages you sent, driver and fare entries, route alerts, reports you filed, people you blocked, warnings and waiting-list entries. Other people's data, reactions and push-notification keys are not included."
                    className={`flex min-h-[44px] items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait`}
                  >
                    <Download size={15} className={isDark && !isPaper ? "text-teal-400" : "text-teal-700"} />
                    <span>{exportBusy ? "Preparing download…" : "Download my data"}</span>
                  </button>

                  <div
                    className={`h-px w-full my-0.5 ${
                      isPaper ? "bg-[#2A2420]/15" : isDark ? "bg-white/10" : "bg-black/10"
                    }`}
                  />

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
                          isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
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
                    <History size={15} className={isDark && !isPaper ? "text-purple-400" : "text-purple-700"} />
                    <span>My Rides</span>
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
                    <Languages size={15} className={isDark && !isPaper ? "text-sky-400" : "text-sky-700"} />
                    <span>Telugu Auto Phrases</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowCreatorModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <Code2 size={15} className={isDark && !isPaper ? "text-indigo-400" : "text-indigo-700"} />
                    <span>About Creator</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowBuyCoffeeModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <Coffee size={15} className={isDark && !isPaper ? "text-orange-400" : "text-orange-700"} />
                    <span>Buy Creator a Coffee</span>
                  </button>

                  <button
                    onClick={() => {
                      setShowSettingsMenu(false);
                      setShowTermsModal(true);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl ${isDark ? "hover:bg-white/5 text-white" : "hover:bg-black/5 text-zinc-900"} text-xs font-bold w-full text-left transition-colors cursor-pointer`}
                  >
                    <ShieldCheck size={15} className={isDark && !isPaper ? "text-blue-400" : "text-blue-700"} />
                    <span>Terms & Privacy Policy</span>
                  </button>
                </div>
              </>
            )}
          </div>
          </div>
        </div>
      )}
    </header>
    <GuideModal isOpen={showGuide} onClose={() => setShowGuide(false)} />
    {showExportConfirm && (
      <ModalPortal>
        <div className="fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4 animate-fade-in">
          <div
            ref={exportConfirmRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="export-confirm-title"
            aria-describedby="export-confirm-desc"
            className={`w-full max-w-sm ${cardBg} border ${border} rounded-[28px] p-5 space-y-4 shadow-2xl`}
          >
            <h2
              id="export-confirm-title"
              className="text-sm font-black uppercase tracking-wider"
            >
              Download your data?
            </h2>
            <p
              id="export-confirm-desc"
              className={`text-xs font-medium leading-relaxed ${mutedText}`}
            >
              A JSON file with your own Loop data will download to this
              device. It can include your phone number and emergency
              contacts, so keep the file private.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setShowExportConfirm(false)}
                className={`min-h-[44px] rounded-[20px] border ${border} text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer`}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exportBusy}
                onClick={() => {
                  setShowExportConfirm(false);
                  setExportBusy(true);
                  void downloadMyData().finally(() => setExportBusy(false));
                }}
                className="min-h-[44px] rounded-[20px] bg-[#FFC554] text-black text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer disabled:opacity-50"
              >
                Download
              </button>
            </div>
          </div>
        </div>
      </ModalPortal>
    )}
    {showInstallHelp && (
      <ModalPortal>
        <div
          className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}
          onClick={() => setShowInstallHelp(false)}
        >
          <div
            ref={installHelpRef}
            role="dialog"
            aria-modal="true"
            aria-label="Install LOOP"
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm ${isDark ? "bg-[#121214] text-white" : "bg-[#FFFFFF] text-zinc-900"} border ${border} rounded-[28px] p-5 space-y-4 shadow-2xl`}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-black tracking-tight flex items-center gap-2">
                <Download size={17} /> Install LOOP
              </h2>
              <button
                type="button"
                onClick={() => setShowInstallHelp(false)}
                aria-label="Close install instructions"
                className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${isDark ? "bg-white/10" : "bg-black/5"} flex items-center justify-center active:scale-90 transition-transform cursor-pointer`}
              >
                <X size={16} />
              </button>
            </div>
            <p className={`text-xs font-medium leading-relaxed ${mutedText}`}>
              Your browser is not offering a one-tap install here, but you can
              still add LOOP to your home screen:
            </p>
            <ol className="space-y-2.5">
              {installInstructions(detectInstallPlatform()).map((step, i) => (
                <li key={step} className="flex items-start gap-2.5 text-sm font-semibold leading-snug">
                  <span className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-[11px] font-black ${isPaper ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420]" : isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"}`}>
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => setShowInstallHelp(false)}
              className={`w-full h-12 rounded-2xl font-black text-xs uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer ${isPaper ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]" : isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"}`}
            >
              Got it
            </button>
          </div>
        </div>
      </ModalPortal>
    )}
    </>
  );
}
