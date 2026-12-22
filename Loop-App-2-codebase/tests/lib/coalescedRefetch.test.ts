import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createCoalescedRefetch } from "@/lib/coalescedRefetch";

describe("createCoalescedRefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces a burst of events into one delayed run", async () => {
    const task = vi.fn(async () => {});
    const refetch = createCoalescedRefetch(task, {
      delayMs: 800,
      jitterMs: 0,
      random: () => 0,
    });

    for (let i = 0; i < 10; i++) refetch.schedule();
    expect(task).not.toHaveBeenCalled();
    expect(refetch.pending()).toBe(true);

    await vi.advanceTimersByTimeAsync(799);
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(1);
    expect(refetch.pending()).toBe(false);
  });

  it("debounces: each event pushes the run out", async () => {
    const task = vi.fn(async () => {});
    const refetch = createCoalescedRefetch(task, {
      delayMs: 800,
      jitterMs: 0,
      random: () => 0,
    });

    refetch.schedule();
    await vi.advanceTimersByTimeAsync(700);
    refetch.schedule(); // burst continues; run moves to t=1500
    await vi.advanceTimersByTimeAsync(700);
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("maxWait caps how long a continuous burst can starve the run", async () => {
    const task = vi.fn(async () => {});
    const refetch = createCoalescedRefetch(task, {
      delayMs: 800,
      jitterMs: 0,
      maxWaitMs: 2000,
      random: () => 0,
    });

    // Events every 500ms would debounce forever without the cap.
    for (let t = 0; t < 2000; t += 500) {
      refetch.schedule();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("adds jitter so simultaneous clients do not query together", async () => {
    const task = vi.fn(async () => {});
    const refetch = createCoalescedRefetch(task, {
      delayMs: 800,
      jitterMs: 1200,
      random: () => 0.5, // +600ms
    });

    refetch.schedule();
    await vi.advanceTimersByTimeAsync(1399);
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("dedupes while a run is in flight, then runs once more for events that landed during it", async () => {
    let resolveRun: () => void = () => {};
    const task = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = resolve;
        })
    );
    const refetch = createCoalescedRefetch(task, {
      delayMs: 100,
      jitterMs: 0,
      random: () => 0,
    });

    refetch.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);

    // Burst during the in-flight fetch: no parallel run, one trailing.
    refetch.schedule();
    refetch.schedule();
    refetch.schedule();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledTimes(1);

    resolveRun();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(2);

    // No further events: no third run.
    resolveRun();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("drops the run while hidden and reports the drop", async () => {
    const task = vi.fn(async () => {});
    const onHiddenDrop = vi.fn();
    let hidden = true;
    const refetch = createCoalescedRefetch(task, {
      delayMs: 100,
      jitterMs: 0,
      random: () => 0,
      isHidden: () => hidden,
      onHiddenDrop,
    });

    refetch.schedule();
    await vi.advanceTimersByTimeAsync(500);
    expect(task).not.toHaveBeenCalled();
    expect(onHiddenDrop).toHaveBeenCalledTimes(1);

    // Back visible: the next event schedules normally again.
    hidden = false;
    refetch.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("cancel drops a pending run", async () => {
    const task = vi.fn(async () => {});
    const refetch = createCoalescedRefetch(task, {
      delayMs: 100,
      jitterMs: 0,
      random: () => 0,
    });

    refetch.schedule();
    refetch.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).not.toHaveBeenCalled();
  });

  it("a failing task does not break later schedules", async () => {
    const task = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);
    const refetch = createCoalescedRefetch(task, {
      delayMs: 100,
      jitterMs: 0,
      random: () => 0,
    });

    refetch.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    refetch.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(2);
  });
});
