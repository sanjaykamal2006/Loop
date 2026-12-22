import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  startVisibilityPolling,
  jitteredDelayMs,
  POLL_JITTER_MS,
  type PollReason,
} from "@/lib/polling";

// Free-plan squeeze: idle polls must pause while hidden, refresh on
// return, and spread across a jitter window instead of firing in
// synchronized waves from every online client.

let visibility: DocumentVisibilityState = "visible";

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  vi.useRealTimers();
  // Hand the property back to jsdom's own implementation.
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe("jitteredDelayMs", () => {
  it("adds a uniform slice of the jitter window on top of the interval", () => {
    expect(jitteredDelayMs(120_000, 30_000, () => 0)).toBe(120_000);
    expect(jitteredDelayMs(120_000, 30_000, () => 0.5)).toBe(135_000);
    expect(jitteredDelayMs(120_000, 30_000, () => 0.999)).toBe(149_970);
  });

  it("clamps out-of-range rolls and negative jitter", () => {
    expect(jitteredDelayMs(60_000, 15_000, () => 2)).toBe(75_000);
    expect(jitteredDelayMs(60_000, 15_000, () => -1)).toBe(60_000);
    expect(jitteredDelayMs(60_000, -5, () => 0.5)).toBe(60_000);
  });

  it("defaults to the shared jitter window", () => {
    expect(POLL_JITTER_MS).toBe(30_000);
    expect(jitteredDelayMs(120_000, undefined, () => 0.5)).toBe(135_000);
  });
});

describe("startVisibilityPolling", () => {
  it("polls on the jittered cadence while visible", () => {
    const reasons: PollReason[] = [];
    const stop = startVisibilityPolling((r) => { reasons.push(r); }, {
      intervalMs: 120_000,
      jitterMs: 30_000,
      random: () => 0.5, // every delay = 135s
    });

    vi.advanceTimersByTime(134_999);
    expect(reasons).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(reasons).toEqual(["poll"]);
    vi.advanceTimersByTime(135_000);
    expect(reasons).toEqual(["poll", "poll"]);

    stop();
    vi.advanceTimersByTime(600_000);
    expect(reasons).toEqual(["poll", "poll"]);
  });

  it("runs immediately when asked, then starts the cadence", () => {
    const cb = vi.fn();
    const stop = startVisibilityPolling(cb, {
      intervalMs: 120_000,
      jitterMs: 0,
      runImmediately: true,
    });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith("initial");
    vi.advanceTimersByTime(120_000);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb).toHaveBeenLastCalledWith("poll");
    stop();
  });

  it("pauses while hidden and refreshes immediately on return", () => {
    const reasons: PollReason[] = [];
    const stop = startVisibilityPolling((r) => { reasons.push(r); }, {
      intervalMs: 120_000,
      jitterMs: 0,
    });

    vi.advanceTimersByTime(60_000);
    setVisibility("hidden");
    // An hour in the background: zero polls, zero queries.
    vi.advanceTimersByTime(3_600_000);
    expect(reasons).toEqual([]);

    setVisibility("visible");
    expect(reasons).toEqual(["visible"]);
    // Cadence restarts from the return, not from the pre-hide timer.
    vi.advanceTimersByTime(119_999);
    expect(reasons).toEqual(["visible"]);
    vi.advanceTimersByTime(1);
    expect(reasons).toEqual(["visible", "poll"]);
    stop();
  });

  it("defers the initial run until first visible when started hidden", () => {
    visibility = "hidden";
    const reasons: PollReason[] = [];
    const stop = startVisibilityPolling((r) => { reasons.push(r); }, {
      intervalMs: 120_000,
      jitterMs: 0,
      runImmediately: true,
    });

    vi.advanceTimersByTime(600_000);
    expect(reasons).toEqual([]);

    setVisibility("visible");
    expect(reasons).toEqual(["initial"]);
    vi.advanceTimersByTime(120_000);
    expect(reasons).toEqual(["initial", "poll"]);
    stop();
  });

  it("refreshOnVisible=false resumes the timer without refreshing", () => {
    // Directory case: the caller force-refreshes in its own
    // visibility handler; the poller must not double-fetch.
    const reasons: PollReason[] = [];
    const stop = startVisibilityPolling((r) => { reasons.push(r); }, {
      intervalMs: 120_000,
      jitterMs: 0,
      refreshOnVisible: false,
    });

    setVisibility("hidden");
    vi.advanceTimersByTime(600_000);
    setVisibility("visible");
    expect(reasons).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(reasons).toEqual(["poll"]);
    stop();
  });

  it("ignores duplicate visibility events and stops cleanly", () => {
    const cb = vi.fn();
    const stop = startVisibilityPolling(cb, {
      intervalMs: 120_000,
      jitterMs: 0,
    });

    // Spurious visible->visible must not refresh.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(cb).not.toHaveBeenCalled();

    stop();
    setVisibility("hidden");
    setVisibility("visible");
    vi.advanceTimersByTime(600_000);
    expect(cb).not.toHaveBeenCalled();
  });

  it("refreshes on window focus while visible, throttled", () => {
    const reasons: PollReason[] = [];
    const stop = startVisibilityPolling((r) => { reasons.push(r); }, {
      intervalMs: 25_000,
      jitterMs: 0,
    });

    // Focus right after mount: caller just fetched, no refetch.
    window.dispatchEvent(new Event("focus"));
    expect(reasons).toEqual([]);

    // Alt-tab back after a while: instant refresh, cadence restarts.
    vi.advanceTimersByTime(15_000);
    window.dispatchEvent(new Event("focus"));
    expect(reasons).toEqual(["focus"]);

    // Rapid alt-tabbing inside the throttle gap: no stampede.
    vi.advanceTimersByTime(3_000);
    window.dispatchEvent(new Event("focus"));
    expect(reasons).toEqual(["focus"]);

    // Next poll lands a full interval after the focus refresh.
    vi.advanceTimersByTime(21_999);
    expect(reasons).toEqual(["focus"]);
    vi.advanceTimersByTime(1);
    expect(reasons).toEqual(["focus", "poll"]);

    stop();
    vi.advanceTimersByTime(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(reasons).toEqual(["focus", "poll"]);
  });

  it("focus while hidden does nothing; refreshOnFocus=false opts out", () => {
    const cb = vi.fn();
    const stop = startVisibilityPolling(cb, { intervalMs: 25_000, jitterMs: 0 });
    setVisibility("hidden");
    vi.advanceTimersByTime(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(cb).not.toHaveBeenCalled();
    stop();
    setVisibility("visible");

    const cb2 = vi.fn();
    const stop2 = startVisibilityPolling(cb2, {
      intervalMs: 25_000,
      jitterMs: 0,
      refreshOnFocus: false,
    });
    vi.advanceTimersByTime(60_000);
    window.dispatchEvent(new Event("focus"));
    expect(cb2).toHaveBeenCalledTimes(2); // polls only
    expect(cb2).not.toHaveBeenCalledWith("focus");
    stop2();
  });

  it("a throwing or rejecting callback never breaks the schedule", async () => {
    let calls = 0;
    const stop = startVisibilityPolling(
      () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return Promise.reject(new Error("boom"));
      },
      { intervalMs: 60_000, jitterMs: 0 }
    );

    vi.advanceTimersByTime(60_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
    stop();
  });
});
