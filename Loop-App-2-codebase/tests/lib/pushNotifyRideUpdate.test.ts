import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  announcementResetsPhoneSharing,
  buildRideUpdatePushPayload,
  classifyRideAnnouncement,
  isRecentRideAnnouncement,
} from "@/lib/pushNotifyRideUpdate";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";
const RETURN_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const MEMBER2_ID = "44444444-4444-4444-8444-444444444444";

describe("classifyRideAnnouncement", () => {
  it("recognises the edit announcement", () => {
    expect(
      classifyRideAnnouncement(
        "[Update] Ride updated by host:\n• Schedule: Fri, 26 Dec, 9:00 AM"
      )
    ).toEqual({ kind: "update", returnLoopId: null });
  });

  it("recognises the return-trip announcement and extracts the ride id", () => {
    expect(
      classifyRideAnnouncement(
        `Return trip available! Check it out [return_loop:${RETURN_ID}]`
      )
    ).toEqual({ kind: "return-trip", returnLoopId: RETURN_ID });
  });

  it("ordinary chat and lookalikes are not announcements", () => {
    expect(classifyRideAnnouncement("see you at the gate")).toBeNull();
    expect(classifyRideAnnouncement("[Update] hello")).toBeNull();
    expect(
      classifyRideAnnouncement("Return trip available! Check it out")
    ).toBeNull();
    expect(classifyRideAnnouncement(null)).toBeNull();
    expect(classifyRideAnnouncement("")).toBeNull();
  });
});

describe("announcementResetsPhoneSharing", () => {
  it("detects the reset line the edit flow posts", () => {
    expect(
      announcementResetsPhoneSharing(
        "[Update] Ride updated by host:\n• Phone sharing reset: because the route changed, number sharing is off for everyone"
      )
    ).toBe(true);
    expect(
      announcementResetsPhoneSharing("[Update] Ride updated by host:\n• Seats: 4")
    ).toBe(false);
    expect(announcementResetsPhoneSharing(null)).toBe(false);
  });
});

describe("buildRideUpdatePushPayload", () => {
  it("edit copy is generic and names only the destination", () => {
    const payload = buildRideUpdatePushPayload({
      loopId: LOOP_ID,
      destination: "Airport",
      kind: "update",
      phoneSharingReset: false,
    });
    expect(payload.title).toBe("Your ride was updated");
    expect(payload.body).toContain("Airport");
    expect(payload.body).not.toContain("Phone sharing");
    expect(payload.url).toBe(`/?loop=${LOOP_ID}`);
    expect(payload.tag).toBe(`loop-ride-update-${LOOP_ID}`);
  });

  it("consent reset is announced in the push itself", () => {
    const payload = buildRideUpdatePushPayload({
      loopId: LOOP_ID,
      destination: "Airport",
      kind: "update",
      phoneSharingReset: true,
    });
    expect(payload.body).toContain(
      "Phone sharing was reset to off — opt in again"
    );
  });

  it("return-trip copy points at the outbound ride's chat", () => {
    const payload = buildRideUpdatePushPayload({
      loopId: LOOP_ID,
      destination: "Airport",
      kind: "return-trip",
      phoneSharingReset: false,
    });
    expect(payload.title).toBe("Return trip added");
    expect(payload.url).toBe(`/?loop=${LOOP_ID}`);
  });
});

describe("isRecentRideAnnouncement", () => {
  it("accepts just-posted, rejects stale and garbage", () => {
    const now = Date.now();
    expect(isRecentRideAnnouncement(new Date(now).toISOString(), now)).toBe(true);
    expect(
      isRecentRideAnnouncement(new Date(now - 6 * 60_000).toISOString(), now)
    ).toBe(false);
    expect(isRecentRideAnnouncement(null, now)).toBe(false);
    expect(isRecentRideAnnouncement("garbage", now)).toBe(false);
  });
});

// --- dispatch: cap slots, partial-failure release ---------------------------

const sendPushMock = vi.fn();
vi.mock("@/lib/webPush", () => ({
  sendWebPushNotification: (...args: unknown[]) => sendPushMock(args[0]),
}));

const claimedSlots = new Set<string>();
vi.mock("@/lib/rateLimit", () => ({
  checkRateLimit: vi.fn((key: string) => {
    if (claimedSlots.has(key)) {
      return Promise.resolve({ allowed: false, count: 1, remaining: 0, resetInSeconds: 60, resetAt: Date.now() + 60000 });
    }
    claimedSlots.add(key);
    return Promise.resolve({ allowed: true, count: 1, remaining: 0, resetInSeconds: 60, resetAt: Date.now() + 60000 });
  }),
  releaseRateLimit: vi.fn((key: string) => {
    claimedSlots.delete(key);
    return Promise.resolve();
  }),
}));

describe("dispatchRideUpdatePush", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    claimedSlots.clear();
    sendPushMock.mockImplementation((opts: { userIds: string[] }) =>
      Promise.resolve({
        sent: opts.userIds.length,
        failed: 0,
        pruned: 0,
        configured: true,
        sentUserIds: opts.userIds,
        failedUserIds: [],
      })
    );
  });

  it("pushes members once, then caps repeat edits in the window", async () => {
    const { dispatchRideUpdatePush } = await import("@/lib/notifyRideUpdate");
    const args = {
      loopId: LOOP_ID,
      destination: "Airport",
      kind: "update" as const,
      phoneSharingReset: true,
      recipientIds: [MEMBER_ID, MEMBER2_ID],
    };
    const first = await dispatchRideUpdatePush(args);
    expect(first.notified).toBe(true);
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    const sent = sendPushMock.mock.calls[0][0] as {
      payload: { body: string };
    };
    expect(sent.payload.body).toContain("Phone sharing was reset");

    const second = await dispatchRideUpdatePush(args);
    expect(second.reason).toBe("capped");
    expect(sendPushMock).toHaveBeenCalledTimes(1);
  });

  it("partial failure releases only the unreached member's slot", async () => {
    const { dispatchRideUpdatePush } = await import("@/lib/notifyRideUpdate");
    sendPushMock.mockImplementationOnce(() =>
      Promise.resolve({
        sent: 1,
        failed: 1,
        pruned: 0,
        configured: true,
        sentUserIds: [MEMBER_ID],
        failedUserIds: [MEMBER2_ID],
      })
    );
    const args = {
      loopId: LOOP_ID,
      destination: "Airport",
      kind: "update" as const,
      phoneSharingReset: false,
      recipientIds: [MEMBER_ID, MEMBER2_ID],
    };
    await dispatchRideUpdatePush(args);
    const retry = await dispatchRideUpdatePush(args);
    // Only the failed member is retried; the reached one stays capped.
    expect(retry.cappedRecipientIds).toEqual([MEMBER_ID]);
    const retrySent = sendPushMock.mock.calls[1][0] as { userIds: string[] };
    expect(retrySent.userIds).toEqual([MEMBER2_ID]);
  });
});
