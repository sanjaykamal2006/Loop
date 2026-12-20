import { describe, it, expect } from "vitest";
import {
  isAllowedPushEndpoint,
  isSafePushUrl,
  validatePushSendPayload,
} from "@/lib/pushValidation";

describe("isAllowedPushEndpoint", () => {
  it("allows known browser push services", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(
      isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/Qabc")).toBe(true);
    expect(isAllowedPushEndpoint("https://db5p.notify.windows.com/w/?token=abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://sinwns2011501.wns.windows.com/?token=abc")).toBe(true);
  });

  it("rejects SSRF / attacker endpoints", () => {
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://evil-fcm.googleapis.com/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://notify.windows.com.evil.example/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isAllowedPushEndpoint("not a url")).toBe(false);
    expect(isAllowedPushEndpoint("")).toBe(false);
    expect(isAllowedPushEndpoint(null)).toBe(false);
    expect(isAllowedPushEndpoint(42)).toBe(false);
  });
});

describe("isSafePushUrl", () => {
  it("allows relative in-app paths", () => {
    expect(isSafePushUrl("/")).toBe(true);
    expect(isSafePushUrl("/?loop=abc")).toBe(true);
    expect(isSafePushUrl("/ride/123#chat")).toBe(true);
  });

  it("rejects external / protocol-relative / smuggled URLs", () => {
    expect(isSafePushUrl("https://evil.example/phish")).toBe(false);
    expect(isSafePushUrl("//evil.example/phish")).toBe(false);
    expect(isSafePushUrl("/\\evil.example")).toBe(false);
    expect(isSafePushUrl("javascript:alert(1)")).toBe(false);
    expect(isSafePushUrl("")).toBe(false);
    expect(isSafePushUrl(undefined)).toBe(false);
  });
});

describe("validatePushSendPayload", () => {
  it("accepts and dedupes a valid payload, defaulting url to /", () => {
    const res = validatePushSendPayload({
      userIds: ["a", "a", "b"],
      title: "Ride update",
      body: "A passenger joined",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.userIds).toEqual(["a", "b"]);
      expect(res.value.url).toBe("/");
    }
  });

  it("rejects invalid payloads", () => {
    expect(validatePushSendPayload(null).ok).toBe(false);
    expect(validatePushSendPayload({ userIds: [], title: "t", body: "b" }).ok).toBe(false);
    expect(
      validatePushSendPayload({ userIds: [123], title: "t", body: "b" }).ok
    ).toBe(false);
    expect(
      validatePushSendPayload({ userIds: ["a"], title: "", body: "b" }).ok
    ).toBe(false);
    expect(
      validatePushSendPayload({
        userIds: ["a"],
        title: "t",
        body: "x".repeat(501),
      }).ok
    ).toBe(false);
    expect(
      validatePushSendPayload({
        userIds: ["a"],
        title: "t",
        body: "b",
        url: "https://evil.example",
      }).ok
    ).toBe(false);
  });
});
