import { describe, it, expect, vi, afterEach } from "vitest";
import { playNotificationChime, chatDayKey, chatDayLabel } from "@/components/chat/chatUtils";

describe("playNotificationChime", () => {
  const originalAudioContext = (window as any).AudioContext;
  const originalWebkitAudioContext = (window as any).webkitAudioContext;

  afterEach(() => {
    (window as any).AudioContext = originalAudioContext;
    (window as any).webkitAudioContext = originalWebkitAudioContext;
    vi.restoreAllMocks();
  });

  it("does not throw when no AudioContext is available", () => {
    (window as any).AudioContext = undefined;
    (window as any).webkitAudioContext = undefined;
    expect(() => playNotificationChime()).not.toThrow();
  });

  it("creates, wires and starts an oscillator when AudioContext exists", () => {
    const start = vi.fn();
    const stop = vi.fn();
    const oscillatorConnect = vi.fn();
    const oscillator = {
      type: "",
      frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: oscillatorConnect,
      start,
      stop,
    };
    const gainConnect = vi.fn();
    const gain = {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: gainConnect,
    };
    const context = {
      currentTime: 0,
      destination: {},
      createOscillator: () => oscillator,
      createGain: () => gain,
    };
    const AudioContextCtor = vi.fn(function AudioContextMock() {
      return context;
    });
    (window as any).AudioContext = AudioContextCtor;

    playNotificationChime();

    expect(AudioContextCtor).toHaveBeenCalledTimes(1);
    expect(oscillatorConnect).toHaveBeenCalledWith(gain);
    expect(gainConnect).toHaveBeenCalledWith(context.destination);
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("chat day separators", () => {
  const now = new Date(2026, 11, 21, 14, 0, 0); // local time

  it("keys by local calendar day", () => {
    expect(chatDayKey(new Date(2026, 11, 21, 23, 59).toISOString())).toBe("2026-12-21");
    expect(chatDayKey("not-a-date")).toBe("");
  });

  it("labels today and yesterday plainly", () => {
    expect(chatDayLabel(new Date(2026, 11, 21, 9, 0).toISOString(), now)).toBe("Today");
    expect(chatDayLabel(new Date(2026, 11, 20, 23, 0).toISOString(), now)).toBe("Yesterday");
  });

  it("labels older days with weekday and date, year only when needed", () => {
    expect(chatDayLabel(new Date(2026, 11, 18, 9, 0).toISOString(), now)).toMatch(/18 Dec/);
    expect(chatDayLabel(new Date(2026, 11, 18, 9, 0).toISOString(), now)).not.toMatch(/2026/);
    expect(chatDayLabel(new Date(2025, 11, 18, 9, 0).toISOString(), now)).toMatch(/2025/);
    expect(chatDayLabel("junk", now)).toBe("");
  });
});
