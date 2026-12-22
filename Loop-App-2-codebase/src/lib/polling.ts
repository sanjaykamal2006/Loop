"use client";

/**
 * Shared visibility-aware polling (free-plan squeeze).
 *
 * Every idle poll in the app used to run on a bare setInterval: the
 * waitlist badge and trust banner kept querying Supabase every 30s even
 * with the tab/app in the background, and every online user polled on
 * roughly the same cadence, so a departure-hour crowd hit the database
 * in synchronized waves.
 *
 * startVisibilityPolling fixes the three parts that matter:
 *  - Pause while hidden: no timer runs and no query fires until the
 *    page is visible again.
 *  - Refresh on return: becoming visible runs the callback immediately
 *    (unless refreshOnVisible is false, for callers that already
 *    force-refresh in their own visibility handler) and restarts the
 *    cadence from that moment, so a poll never lands seconds after the
 *    return-refresh.
 *  - Jitter: each delay is intervalMs + [0, jitterMs), spreading a
 *    crowd of clients that all opened the app together across the
 *    jitter window instead of one synchronized spike.
 *
 * The callback receives why it ran: "initial" (runImmediately),
 * "poll" (timer), "visible" (returned to foreground), or "focus"
 * (window regained focus while already visible — the desktop
 * alt-tab case visibilitychange never fires for). Focus refreshes
 * are throttled to at most one per FOCUS_REFRESH_MIN_GAP_MS per
 * poller so rapid alt-tabbing cannot stampede the database, and
 * they restart the cadence like a return-to-tab does. Callers with
 * a live channel (chat realtime) can skip "poll" ticks while connected
 * and still refresh on "visible"/"focus", when the socket may have
 * missed events while backgrounded.
 *
 * Since chat-only realtime (2026-12-22) this poller is the ONLY
 * update path outside an open chat room, so the focus refresh is
 * what keeps a desktop/PWA window feeling instant when the student
 * clicks back into it.
 */

/** Minimum gap between a poller run and a focus-triggered refresh. */
export const FOCUS_REFRESH_MIN_GAP_MS = 10_000;

/** Default spread added on top of a poll interval. */
export const POLL_JITTER_MS = 30_000;

export type PollReason = "initial" | "poll" | "visible" | "focus";

export interface VisibilityPollOptions {
  /** Minimum delay between polls. Actual delay adds jitter on top. */
  intervalMs: number;
  /** Random extra delay in [0, jitterMs). Defaults to POLL_JITTER_MS. */
  jitterMs?: number;
  /** Run once as soon as polling starts (deferred until visible if
   *  the page starts hidden). Default false. */
  runImmediately?: boolean;
  /** Run the callback when the page becomes visible again.
   *  Default true. */
  refreshOnVisible?: boolean;
  /** Run the callback when the window regains focus while visible
   *  (throttled, see FOCUS_REFRESH_MIN_GAP_MS). Default true. */
  refreshOnFocus?: boolean;
  /** Injectable for tests; defaults to Math.random. */
  random?: () => number;
}

/** intervalMs + a uniform random slice of jitterMs. */
export function jitteredDelayMs(
  intervalMs: number,
  jitterMs: number = POLL_JITTER_MS,
  random: () => number = Math.random
): number {
  const roll = Math.min(Math.max(random(), 0), 1);
  return intervalMs + Math.floor(roll * Math.max(jitterMs, 0));
}

function pageIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * Start polling; returns a stop function that clears the timer and
 * removes the visibility listener. A callback that throws or rejects
 * never breaks the schedule — callers own their error handling.
 */
export function startVisibilityPolling(
  callback: (reason: PollReason) => void | Promise<void>,
  options: VisibilityPollOptions
): () => void {
  const {
    intervalMs,
    jitterMs = POLL_JITTER_MS,
    runImmediately = false,
    refreshOnVisible = true,
    refreshOnFocus = true,
    random = Math.random,
  } = options;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wasVisible = pageIsVisible();
  let pendingInitial = runImmediately;
  // Seeded at start: the caller just fetched on mount, so a focus
  // event in the first seconds must not refetch the same data.
  let lastRunAt = Date.now();

  const run = (reason: PollReason) => {
    if (stopped) return;
    lastRunAt = Date.now();
    try {
      const result = callback(reason);
      if (result && typeof result.catch === "function") {
        result.catch(() => {
          // Swallowed on purpose: a failed poll retries next cycle.
        });
      }
    } catch {
      // Same: never let one bad tick kill the schedule.
    }
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    clearTimer();
    if (stopped || !pageIsVisible()) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped || !pageIsVisible()) return;
      run("poll");
      schedule();
    }, jitteredDelayMs(intervalMs, jitterMs, random));
  };

  const onVisibilityChange = () => {
    const visible = pageIsVisible();
    if (visible === wasVisible) return;
    wasVisible = visible;
    if (!visible) {
      // Backgrounded: stop the clock entirely. Zero queries while hidden.
      clearTimer();
      return;
    }
    if (pendingInitial) {
      pendingInitial = false;
      run("initial");
    } else if (refreshOnVisible) {
      run("visible");
    }
    schedule();
  };

  const onFocus = () => {
    if (stopped || !refreshOnFocus || !pageIsVisible()) return;
    if (Date.now() - lastRunAt < FOCUS_REFRESH_MIN_GAP_MS) return;
    run("focus");
    // Restart the cadence from the refresh, same as visibility return.
    schedule();
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onFocus);
  }

  if (wasVisible) {
    if (pendingInitial) {
      pendingInitial = false;
      run("initial");
    }
    schedule();
  }
  // Started hidden: no timer, no query; the first visibilitychange to
  // visible runs the pending initial / refresh and starts the cadence.

  return () => {
    stopped = true;
    clearTimer();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onFocus);
    }
  };
}
