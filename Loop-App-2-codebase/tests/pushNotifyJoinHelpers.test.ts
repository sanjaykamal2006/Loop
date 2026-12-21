import { describe, it, expect } from "vitest";
import {
  buildJoinPushPayload,
  isRecentJoin,
  parseNotifyJoinBody,
  sanitizePushText,
} from "@/lib/pushNotifyJoin";
import {
  hasTypedConfirmation,
  isRecentSignIn,
  parseDeleteBody,
} from "@/lib/accountDeleteAuth";
import { readJsonBody } from "@/lib/requestBody";

const LOOP_ID = "11111111-1111-4111-8111-111111111111";

describe("parseNotifyJoinBody", () => {
  it("accepts only a loopId", () => {
    expect(parseNotifyJoinBody({ loopId: LOOP_ID })).toEqual({ ok: true, loopId: LOOP_ID });
  });
  it("rejects smuggled dispatch fields and non-UUIDs", () => {
    expect(parseNotifyJoinBody({ loopId: LOOP_ID, title: "x" }).ok).toBe(false);
    expect(parseNotifyJoinBody({ loopId: "not-a-uuid" }).ok).toBe(false);
    expect(parseNotifyJoinBody(null).ok).toBe(false);
    expect(parseNotifyJoinBody([LOOP_ID]).ok).toBe(false);
  });
});

describe("isRecentJoin / isRecentSignIn", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  it("accepts within 10 minutes, rejects older/null/future", () => {
    expect(isRecentJoin(new Date(now - 9 * 60000).toISOString(), now)).toBe(true);
    expect(isRecentJoin(new Date(now - 11 * 60000).toISOString(), now)).toBe(false);
    expect(isRecentJoin(null, now)).toBe(false);
    expect(isRecentJoin(new Date(now + 5 * 60000).toISOString(), now)).toBe(false);
    expect(isRecentSignIn(new Date(now - 60000).toISOString(), now)).toBe(true);
    expect(isRecentSignIn(undefined, now)).toBe(false);
  });
});

describe("buildJoinPushPayload", () => {
  it("uses fixed template, relative URL, per-ride tag", () => {
    const payload = buildJoinPushPayload({
      loopId: LOOP_ID,
      joinerName: "  Asha\nRao ",
      destination: "Airport",
    });
    expect(payload.title).toBe("New passenger on your ride");
    expect(payload.body).toBe("Asha Rao joined your ride to Airport.");
    expect(payload.url).toBe(`/?loop=${LOOP_ID}`);
    expect(payload.tag).toBe(`loop-join-${LOOP_ID}`);
  });
  it("falls back gracefully and truncates long text", () => {
    const payload = buildJoinPushPayload({ loopId: LOOP_ID, joinerName: null, destination: "x".repeat(200) });
    expect(payload.body.startsWith("A student joined your ride to ")).toBe(true);
    expect(payload.body.length).toBeLessThan(120);
    expect(sanitizePushText("a\u0000b", 10)).toBe("a b");
  });
});

describe("account delete auth helpers", () => {
  it("requires exact typed confirmation", () => {
    expect(hasTypedConfirmation(parseDeleteBody({ confirmation: "DELETE" }))).toBe(true);
    expect(hasTypedConfirmation(parseDeleteBody({ confirmation: "delete" }))).toBe(false);
    expect(hasTypedConfirmation(parseDeleteBody({}))).toBe(false);
    expect(parseDeleteBody({ confirmation: "DELETE", password: "" }).password).toBeNull();
  });
});

describe("readJsonBody", () => {
  const makeReq = (body: string) =>
    new Request("http://localhost/x", { method: "POST", body });

  it("parses small JSON and empty bodies", async () => {
    await expect(readJsonBody(makeReq('{"a":1}'), 100)).resolves.toEqual({ ok: true, value: { a: 1 } });
    await expect(readJsonBody(makeReq(""), 100)).resolves.toEqual({ ok: true, value: {} });
  });
  it("rejects oversized and invalid bodies", async () => {
    await expect(readJsonBody(makeReq("x".repeat(101)), 100)).resolves.toEqual({
      ok: false,
      error: "too_large",
    });
    await expect(readJsonBody(makeReq("{nope"), 100)).resolves.toEqual({
      ok: false,
      error: "invalid_json",
    });
  });
});
