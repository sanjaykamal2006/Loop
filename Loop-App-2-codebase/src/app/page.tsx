"use client";

import { logger } from "@/lib/logger";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import AuthLogin from "../components/sections/AuthLogin";
import MainApp from "../components/sections/MainApp";
import ErrorBoundary from "@/components/ErrorBoundary";
import { clearUserStorage } from "@/lib/storage";
import { rememberPendingRide, PENDING_RIDE_STORAGE_KEY } from "@/lib/rideLink";
import { rememberPendingRideRoute } from "@/lib/appRoute";
// Side-effect import: start capturing the browser install prompt now,
// before login, so the Install App button still has it after sign-in.
import "@/lib/installPrompt";
import { Session } from "@supabase/supabase-js";
import { isAllowedInstitutionalEmail } from "@/lib/authConfig";

function checkIsRecovery(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  return (
    hash.includes("type=recovery") ||
    search.includes("type=recovery") ||
    (hash.includes("access_token=") && hash.includes("recovery")) ||
    (search.includes("code=") && (search.includes("recovery") || hash.includes("recovery")))
  );
}

function getCachedOfflineSession(): Session | null {
  if (typeof window === "undefined") return null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("sb-") && key.endsWith("-auth-token")) {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.user?.id) return parsed as Session;
        }
      }
    }
    const legacy = localStorage.getItem("loop_offline_session");
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (parsed?.user?.id) return parsed as Session;
    }
  } catch (err) { logger.error("src/app/page.tsx: swallowed non-fatal error", err); }
  return null;
}


// Whitelist revocation at the session check (REPORT_FRESH2 M11): an
// external account whose email was removed from the whitelist is
// signed out on load instead of riding its existing session.
// Institutional-domain sessions skip the check entirely and can never
// be locked out by it. Only an explicit denial signs out — a network
// error / 429 / 503 keeps the session (the Auth ban applied by
// whitelist sync still cuts sign-in and token refresh server-side).
let externalSessionCheckedFor: string | null = null;
async function enforceExternalWhitelist(
  liveSession: Session,
  onRevoked: () => void
): Promise<void> {
  const email = liveSession.user?.email?.toLowerCase().trim() ?? "";
  if (!email || isAllowedInstitutionalEmail(email)) return;
  if (externalSessionCheckedFor === email) return;
  externalSessionCheckedFor = email;
  try {
    const res = await fetch("/api/auth/validate-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, isLogin: true }),
    });
    if (res.status !== 403) return;
    const data = await res.json().catch(() => null);
    if (data?.allowed === false) {
      await supabase.auth.signOut().catch(() => {});
      clearUserStorage();
      onRevoked();
    }
  } catch {
    // Inconclusive (offline etc.): keep the session, see note above.
    externalSessionCheckedFor = null;
  }
}

export default function Home() {
  // Hydration contract: the first client render must match the server
  // HTML (loading shell, no session). Reading the cached session /
  // recovery hash in the state initializer made a reload of e.g. /create
  // render the signed-in app against server loading markup — React
  // hydration error #418. Both are restored in the effect below, one
  // tick after mount, before the live session check resolves.
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isPasswordReset, setIsPasswordReset] = useState<boolean>(false);

  useEffect(() => {
    const cachedSession = getCachedOfflineSession();
    if (cachedSession) {
      setSession(cachedSession);
      setLoading(false);
    }
    // Ride invite link opened while logged out: remember the ride so login
    // lands on it even if an auth flow redirects through the bare origin
    // and drops ?loop=. Only a validated UUID is stored (rideLink.ts).
    rememberPendingRide(window.location.search);
    // Same handoff for the /ride/<uuid> link shape.
    rememberPendingRideRoute(window.location.pathname);

    // Detect password recovery token in URL hash or search params
    if (checkIsRecovery()) {
      setIsPasswordReset(true);
    }

    const fallbackTimer = setTimeout(() => {
      setLoading(false);
    }, 1500);

    supabase.auth
      .getSession()
      .then(({ data: { session: liveSession } }) => {
        clearTimeout(fallbackTimer);
        if (liveSession) {
          setSession(liveSession);
          void enforceExternalWhitelist(liveSession, () => setSession(null));
        } else if (typeof navigator !== "undefined" && !navigator.onLine) {
          const offlineFallback = getCachedOfflineSession();
          if (offlineFallback) setSession(offlineFallback);
        } else {
          setSession(null);
        }
        setLoading(false);
      })
      .catch(() => {
        clearTimeout(fallbackTimer);
        const offlineFallback = getCachedOfflineSession();
        if (offlineFallback) setSession(offlineFallback);
        setLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY") {
        setIsPasswordReset(true);
      }
      if (nextSession) {
        setSession(nextSession);
        if (event === "SIGNED_IN") {
          void enforceExternalWhitelist(nextSession, () => setSession(null));
        }
      } else if (event === "SIGNED_OUT" && (typeof navigator === "undefined" || navigator.onLine)) {
        setSession(null);
        clearUserStorage();
        // A remembered invite belongs to the signed-out student's flow;
        // don't land the next account on this device on that ride.
        try { sessionStorage.removeItem(PENDING_RIDE_STORAGE_KEY); } catch { /* ignore */ }
      } else if (
        event === "INITIAL_SESSION" &&
        !nextSession &&
        !checkIsRecovery() &&
        typeof navigator !== "undefined" &&
        navigator.onLine
      ) {
        // Supabase itself found no session while online: the cached snapshot
        // the UI booted with is dead, and keeping it mounted renders a
        // "logged-in" shell whose every request fails server-side. Show the
        // login screen instead.
        setSession(null);
        clearUserStorage();
      }
    });

    return () => {
      clearTimeout(fallbackTimer);
      subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-black relative loop-dark-surface overflow-hidden">
        <div className="dot-matrix-bg text-white" />
        <div className="relative z-10 flex flex-col items-center gap-6">
          <h1 className="text-5xl font-black tracking-tighter text-white">LOOP</h1>
          <div className="flex items-center gap-2">
            <div className="w-1.5 h-1.5 rounded-full bg-[#FFC554] animate-pulse" />
            <div className="w-1.5 h-1.5 rounded-full bg-[#FFC554] animate-pulse [animation-delay:150ms]" />
            <div className="w-1.5 h-1.5 rounded-full bg-[#FFC554] animate-pulse [animation-delay:300ms]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      {isPasswordReset ? (
        <main id="main-content">
          <AuthLogin
            initialPasswordReset={true}
            onPasswordResetComplete={() => {
              setIsPasswordReset(false);
              if (typeof window !== "undefined") {
                window.history.replaceState(null, "", window.location.pathname);
              }
            }}
          />
        </main>
      ) : (
        <main id="main-content">
          {session ? (
            <MainApp session={session} />
          ) : (
            <AuthLogin
              onStartPasswordReset={() => setIsPasswordReset(true)}
              onPasswordResetComplete={() => {
                setIsPasswordReset(false);
                if (typeof window !== "undefined") {
                  window.history.replaceState(null, "", window.location.pathname);
                }
              }}
            />
          )}
        </main>
      )}
    </ErrorBoundary>
  );
}
