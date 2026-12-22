"use client";

/**
 * Coalesced refetch scheduler for realtime events.
 *
 * Why: every realtime event used to trigger its own refetch on every
 * online client at the same instant (one ride created = 3 queries x
 * every online user; one chat message = a 25-row refetch x every
 * viewer). On the Supabase free plan that thundering herd is the
 * fastest way to burn egress/CPU. This scheduler turns a burst of
 * events into ONE delayed run:
 *
 * - Trailing debounce: each schedule() pushes the run out by
 *   delayMs + random jitter, so clients that all received the same
 *   event do not all query in the same millisecond.
 * - maxWaitMs caps how long a continuous burst can starve the run.
 * - In-flight dedupe: schedule() during a run marks one trailing
 *   run (the in-flight fetch may have started before the latest
 *   event landed); further schedules coalesce into that same run.
 * - Hidden skip: if the tab is hidden when the timer fires, the run
 *   is dropped instead of querying for a screen nobody is looking
 *   at. Callers must refresh on visibilitychange (both current
 *   callers already do), which covers whatever was dropped.
 */

export interface CoalescedRefetch {
  /** Request a run; bursts coalesce into a single delayed run. */
  schedule: () => void;
  /** Drop any pending/trailing run (unmount / loop switch). Scheduler stays usable. */
  cancel: () => void;
  /** True while a run is waiting on its timer. */
  pending: () => boolean;
}

export interface CoalescedRefetchOptions {
  /** Base debounce delay before the run. Default 800ms. */
  delayMs?: number;
  /** Extra uniform random delay in [0, jitterMs). Default 800ms. */
  jitterMs?: number;
  /** Hard cap from first schedule() of a burst to the run. Default 4000ms. */
  maxWaitMs?: number;
  /** Checked when the timer fires; true drops the run. Default: document.hidden. */
  isHidden?: () => boolean;
  /** Called when a run is dropped for hiddenness, to clear queued state. */
  onHiddenDrop?: () => void;
  /** Injectable for tests. Default Math.random. */
  random?: () => number;
}

export function createCoalescedRefetch(
  task: () => void | Promise<void>,
  options: CoalescedRefetchOptions = {}
): CoalescedRefetch {
  const delayMs = options.delayMs ?? 800;
  const jitterMs = options.jitterMs ?? 800;
  const maxWaitMs = options.maxWaitMs ?? 4000;
  const isHidden =
    options.isHidden ??
    (() => typeof document !== "undefined" && document.hidden);
  const random = options.random ?? Math.random;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let burstStartedAt: number | null = null;
  let running = false;
  let trailingRequested = false;

  const armTimer = () => {
    const now = Date.now();
    if (burstStartedAt === null) burstStartedAt = now;
    const wanted = now + delayMs + random() * jitterMs;
    const deadline = Math.min(wanted, burstStartedAt + maxWaitMs);
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, deadline - now));
  };

  const fire = () => {
    timer = null;
    burstStartedAt = null;
    if (isHidden()) {
      // Dropped on purpose: the caller's visibilitychange refresh
      // covers this when the user actually looks at the screen.
      trailingRequested = false;
      options.onHiddenDrop?.();
      return;
    }
    if (running) {
      trailingRequested = true;
      return;
    }
    running = true;
    void Promise.resolve()
      .then(task)
      .catch(() => {
        // Task errors are the task's to log; a failed refresh must
        // never break the scheduler or surface as unhandled.
      })
      .finally(() => {
        running = false;
        if (trailingRequested) {
          trailingRequested = false;
          armTimer();
        }
      });
  };

  return {
    schedule() {
        if (running && timer === null) {
        // Coalesce into one trailing run after the in-flight fetch.
        // Arm the timer too so the trailing run keeps its jitter
        // spread instead of firing the instant the fetch resolves
        // (every client would resolve at roughly the same time).
        trailingRequested = true;
        armTimer();
        return;
      }
      armTimer();
    },
    cancel() {
      trailingRequested = false;
      burstStartedAt = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    pending() {
      return timer !== null;
    },
  };
}
