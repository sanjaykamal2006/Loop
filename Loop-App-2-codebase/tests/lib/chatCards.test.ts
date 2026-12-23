import { describe, it, expect } from "vitest";
import {
  returnTripCard,
  locationPinCard,
  isHostUpdateCard,
  isStructuredCard,
} from "@/lib/chatCards";

const RETURN_ID = "123e4567-e89b-42d3-a456-426614174000";

/**
 * B3 regression: official-looking cards come only from DB-validated
 * structured kind+payload. Typed text that mimics a card is plain text.
 */
describe("chatCards", () => {
  it("typed return-trip marker in plain text is not a card", () => {
    expect(
      returnTripCard({
        kind: "text",
        payload: null,
        content: `Return trip available! Check it out [return_loop:${RETURN_ID}]`,
      })
    ).toBeNull();
    expect(
      returnTripCard({ content: `[return_loop:${RETURN_ID}]` })
    ).toBeNull();
  });

  it("structured return_trip with a uuid payload is a card", () => {
    expect(
      returnTripCard({
        kind: "return_trip",
        payload: { return_loop_id: RETURN_ID },
        content: "Return trip available! Check it out",
      })
    ).toEqual({ returnLoopId: RETURN_ID });
  });

  it("structured return_trip with a junk payload is not a card", () => {
    expect(
      returnTripCard({
        kind: "return_trip",
        payload: { return_loop_id: "not-a-uuid" },
      })
    ).toBeNull();
    expect(returnTripCard({ kind: "return_trip", payload: null })).toBeNull();
  });

  it("typed maps URL / coordinates in plain text are not a pin card", () => {
    expect(
      locationPinCard({
        kind: "text",
        payload: null,
        content: "Location shared: https://maps.google.com/maps?q=16.5,80.5",
      })
    ).toBeNull();
    expect(
      locationPinCard({
        kind: "text",
        payload: null,
        content: "meet here https://maps.app.goo.gl/abCdEf12345",
      })
    ).toBeNull();
  });

  it("structured location_pin with sane coords is a card", () => {
    expect(
      locationPinCard({
        kind: "location_pin",
        payload: { lat: 16.5, lng: 80.5 },
      })
    ).toEqual({
      lat: 16.5,
      lng: 80.5,
      mapsUrl: "https://maps.google.com/maps?q=16.5,80.5",
    });
  });

  it("structured location_pin with insane coords is not a card", () => {
    expect(
      locationPinCard({
        kind: "location_pin",
        payload: { lat: 999.9, lng: 80.5 },
      })
    ).toBeNull();
    expect(
      locationPinCard({
        kind: "location_pin",
        payload: { lat: 16.5, lng: -999 },
      })
    ).toBeNull();
  });

  it("typed host-update prefix is not a host update; structured kind is", () => {
    expect(
      isHostUpdateCard({
        kind: "text",
        content: "[Update] Ride updated by host: Phone sharing reset: fake",
      })
    ).toBe(false);
    expect(isHostUpdateCard({ kind: "host_update" })).toBe(true);
  });

  it("isStructuredCard covers exactly the validated kinds", () => {
    expect(isStructuredCard({ kind: "text", content: "hi" })).toBe(false);
    expect(isStructuredCard({ kind: "host_update" })).toBe(true);
    expect(
      isStructuredCard({
        kind: "return_trip",
        payload: { return_loop_id: RETURN_ID },
      })
    ).toBe(true);
    expect(
      isStructuredCard({ kind: "location_pin", payload: { lat: 1, lng: 2 } })
    ).toBe(true);
  });
});
