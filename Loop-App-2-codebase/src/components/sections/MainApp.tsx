"use client";

import React from "react";
import dynamic from "next/dynamic";
import { Session } from "@supabase/supabase-js";
import { LoopProvider, useLoop } from "@/lib/LoopContext";
import type { View } from "@/lib/types";
import { logger, getDiagnosticLogs } from "@/lib/logger";
import { installGlobalErrorHandlers, reportClientError } from "@/lib/clientTelemetry";

import AppHeader from "./AppHeader";
import HomeView from "./HomeView";
import BottomNav from "./BottomNav";
import GenderModal from "./GenderModal";
import NotificationOptInPrompt from "./NotificationOptInPrompt";
import EmergencyContactModal from "./EmergencyContactModal";
import SosModal from "./SosModal";

// Heavy, conditional screens and modals are split out so the first paint only
// pays for Home + navigation. BuyCoffeeModal also pulls in the QR encoder.
// Tab switches never show a full-page spinner: chunks are preloaded on
// idle (below), and if one is somehow still in flight the fallback is a
// quiet skeleton in the shape of the incoming screen, not a spinner.
const viewLoading = () => (
  <div className="flex-1 w-full py-2 space-y-3" aria-busy="true" aria-label="Loading view">
    <div className="h-24 rounded-[24px] bg-current opacity-[0.06] animate-pulse" />
    <div className="h-24 rounded-[24px] bg-current opacity-[0.06] animate-pulse" />
    <div className="h-24 rounded-[24px] bg-current opacity-[0.06] animate-pulse" />
  </div>
);

const VIEW_LOADERS = [
  () => import("./CreateView"),
  () => import("./ChatListView"),
  () => import("./ChatView"),
  () => import("./ProfileView"),
  () => import("./RideDetailsView"),
  () => import("./TrustedVehiclesView"),
  () => import("./PastLoopsView"),
];

const CreateView = dynamic(() => import("./CreateView"), { loading: viewLoading });
const ChatListView = dynamic(() => import("./ChatListView"), { loading: viewLoading });
const ChatView = dynamic(() => import("./ChatView"), { loading: viewLoading });
const ProfileView = dynamic(() => import("./ProfileView"), { loading: viewLoading });
const RideDetailsView = dynamic(() => import("./RideDetailsView"), { loading: viewLoading });
const TrustedVehiclesView = dynamic(() => import("./TrustedVehiclesView"), { loading: viewLoading });
const PastLoopsView = dynamic(() => import("./PastLoopsView"), { loading: viewLoading });

const TermsModal = dynamic(() => import("./TermsModal"));
const CreatorModal = dynamic(() => import("./CreatorModal"));
const TeluguGuideModal = dynamic(() => import("./TeluguGuideModal"));
const BuyCoffeeModal = dynamic(() => import("./BuyCoffeeModal"));

if (typeof window !== "undefined") {
  installGlobalErrorHandlers();

  // Wire client-side crash telemetry to a durable server-side log sink.
  logger.registerTelemetryHandler((entry) => {
    if (entry.level === "error") {
      reportClientError(entry);
      try {
        sessionStorage.setItem("loop_last_crash", JSON.stringify({
          time: entry.timestamp,
          message: entry.message,
          error: entry.error,
        }));
      } catch (err) { logger.error("src/components/sections/MainApp.tsx: swallowed non-fatal error", err); }
    }
  });

  // Expose diagnostic buffer on window for DevTools and live triage
  (window as unknown as { __LOOP_DIAGNOSTICS__?: typeof getDiagnosticLogs }).__LOOP_DIAGNOSTICS__ = getDiagnosticLogs;
}

const TAB_ORDER: Record<string, number> = {
  home: 0,
  create: 1,
  "chat-list": 2,
  profile: 3,
};

const DETAIL_VIEWS = new Set<View>([
  "ride-details",
  "chat",
  "trusted-vehicles",
  "past-loops",
]);

function AppContent() {
  const {
    view,
    selectedLoop,
    theme,
    showTermsModal,
    setShowTermsModal,
    showTeluguGuideModal,
    setShowTeluguGuideModal,
    showCreatorModal,
    setShowCreatorModal,
    showBuyCoffeeModal,
    setShowBuyCoffeeModal,
    triggerSos,
  } = useLoop();
  const { isDark, isPaper, bg, text } = theme;

  // Apple iOS Directional Navigation State Controller
  const [navState, setNavState] = React.useState<{
    currentView: View;
    prevView: View | null;
    animClass: string;
  }>({
    currentView: view,
    prevView: null,
    animClass: "animate-ios-fade",
  });

  if (navState.currentView !== view) {
    const prev = navState.currentView;
    let nextAnim = "animate-ios-fade";

    if (DETAIL_VIEWS.has(view) && !DETAIL_VIEWS.has(prev)) {
      // Pushing forward into detail screen from root tab (e.g. Home -> Ride Details)
      nextAnim = "animate-ios-push";
    } else if (!DETAIL_VIEWS.has(view) && DETAIL_VIEWS.has(prev)) {
      // Popping backward returning to root tab from detail screen (e.g. Ride Details -> Home)
      nextAnim = "animate-ios-pop";
    } else if (DETAIL_VIEWS.has(view) && DETAIL_VIEWS.has(prev)) {
      // Transitioning between detail screens (e.g. Ride Details -> Chat)
      nextAnim = view === "chat" ? "animate-ios-push" : "animate-ios-pop";
    } else if (TAB_ORDER[view] !== undefined && TAB_ORDER[prev] !== undefined) {
      // Directional sliding between peer root tabs
      nextAnim = TAB_ORDER[view] > TAB_ORDER[prev] ? "animate-ios-tab-right" : "animate-ios-tab-left";
    }

    setNavState({
      currentView: view,
      prevView: prev,
      animClass: nextAnim,
    });
  }

  React.useEffect(() => {
    document.body.style.backgroundColor = isPaper ? "#F8F5EE" : isDark ? "#000000" : "#F2EFE9";
  }, [isDark, isPaper]);

  // Warm every screen chunk once the first screen is idle, so switching
  // tabs is instant instead of flashing a loading state.
  React.useEffect(() => {
    const preload = () => {
      VIEW_LOADERS.forEach((load) => {
        load().catch(() => {
          /* a failed preload just means the tab loads on demand */
        });
      });
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(preload, { timeout: 2500 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(preload, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className={`flex flex-col h-[100dvh] w-full max-w-md md:max-w-2xl mx-auto ${bg} ${text} relative overflow-hidden font-sans`}>
      {isPaper ? (
        <div className="paper-ruled-bg" />
      ) : (
        <div className={`dot-matrix-bg transition-colors duration-1000 ${isDark ? "text-white" : "text-black"}`} />
      )}

      {/* When in past-loops, the view manages its own top bar / back button */}
      {view !== "past-loops" && <AppHeader />}


      {/* Chat gets its own full-height container with native Apple push/pop physics */}
      {view === "chat" ? (
        <div key="view-chat" className={`flex-1 flex flex-col min-h-0 ${navState.animClass}`}>
          {selectedLoop ? <ChatView /> : <ChatListView />}
        </div>
      ) : (
        <main
          data-app-scroll
          key={`view-${view}`}
          className={`flex-1 relative z-0 px-4 sm:px-5 scrollbar-hide flex flex-col ${navState.animClass} overflow-y-auto overflow-x-hidden w-full max-w-full pb-24 ${view === "past-loops" ? "pt-5" : ""}`}
        >
          {view === "home" && <HomeView />}
          {view === "create" && <CreateView />}
          {view === "chat-list" && <ChatListView />}
          {view === "profile" && <ProfileView />}
          {view === "ride-details" && (selectedLoop ? <RideDetailsView /> : <HomeView />)}
          {view === "trusted-vehicles" && <TrustedVehiclesView />}
          {view === "past-loops" && <PastLoopsView />}
        </main>
      )}

      {/* SOS reachable from every screen, not only ride/chat
          (FRESH4 major 10). Ride/chat keep their own in-context SOS
          buttons, so the floating one hides there to avoid duplicates. */}
      {view !== "chat" && view !== "ride-details" && (
        <button
          type="button"
          data-testid="global-sos-btn"
          aria-label="Emergency SOS — message your emergency contact"
          onClick={() => triggerSos()}
          className="absolute right-4 bottom-24 z-40 min-w-[52px] min-h-[52px] px-3 rounded-full bg-red-700 text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-red-700/30 active:scale-95 transition-transform cursor-pointer"
        >
          SOS
        </button>
      )}
      <BottomNav />
      <NotificationOptInPrompt />
      <GenderModal />
      <EmergencyContactModal />
      <SosModal />
      <TermsModal isOpen={showTermsModal} onClose={() => setShowTermsModal(false)} />
      <TeluguGuideModal isOpen={showTeluguGuideModal} onClose={() => setShowTeluguGuideModal(false)} />
      <CreatorModal isOpen={showCreatorModal} onClose={() => setShowCreatorModal(false)} />
      <BuyCoffeeModal isOpen={showBuyCoffeeModal} onClose={() => setShowBuyCoffeeModal(false)} />
    </div>
  );
}

export default function MainApp({ session }: { session: Session }) {
  return (
    <LoopProvider session={session}>
      <AppContent />
    </LoopProvider>
  );
}
