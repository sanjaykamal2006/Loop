import { describe, expect, it } from "vitest";
import {
  broadcastPiiError,
  containsBroadcastPii,
  mapDbConstraintError,
  validateExpectedFare,
} from "@/lib/dbBounds";
import { composeSosMessage } from "@/components/sections/SosModal";

/**
 * Fresh-eyes security round, pure-logic half (20261127):
 *  - broadcast-field PII guard mirrors the DB CHECK,
 *  - SOS message actually carries the host registration number,
 *  - DB errors for the new guards map to specific user messages.
 * The DB-enforced half lives in tests/integration/fresh-security.test.ts.
 */
describe("containsBroadcastPii", () => {
  it("rejects phone-like digit runs however they are separated", () => {
    expect(containsBroadcastPii("Call 9876543210")).toBe(true);
    expect(containsBroadcastPii("Station +91 98765 43210")).toBe(true);
    expect(containsBroadcastPii("98765-43210 gate")).toBe(true);
    expect(containsBroadcastPii("(98765) 43210")).toBe(true);
  });

  it("rejects email addresses", () => {
    expect(containsBroadcastPii("meet victim@example.com")).toBe(true);
    expect(containsBroadcastPii("a.b+tag@vitapstudent.ac.in")).toBe(true);
  });

  it("allows ordinary locations, dates and short numbers", () => {
    expect(containsBroadcastPii("Campus Gate 2")).toBe(false);
    expect(containsBroadcastPii("Vijayawada Railway Station, Platform 4")).toBe(false);
    expect(containsBroadcastPii("Hostel D, Block 3, 2026")).toBe(false);
    expect(containsBroadcastPii("Pin 522237")).toBe(false);
    expect(containsBroadcastPii("")).toBe(false);
    expect(containsBroadcastPii(null)).toBe(false);
    expect(containsBroadcastPii(undefined)).toBe(false);
  });

  it("broadcastPiiError checks every field", () => {
    expect(broadcastPiiError(["Campus", "Airport", "exam"])).toBeNull();
    expect(broadcastPiiError(["Campus", "call 9876543210"])).toMatch(/phone number or email/);
  });

  it("fare validation rejects PII locations", () => {
    expect(
      validateExpectedFare({ fromLocation: "Campus", toLocation: "9876543210", amount: 200 })
    ).toMatch(/phone number or email/);
    expect(
      validateExpectedFare({ fromLocation: "Campus", toLocation: "Station", amount: 200 })
    ).toBeNull();
  });
});

describe("composeSosMessage", () => {
  const ride = {
    id: "loop-1",
    creator_id: "host-1",
    destination: "Airport",
    start_point: "Campus Gate",
    departure_time: "2026-12-25T10:00:00.000Z",
    status: "open",
    creator: { display_name: "Host Name", reg_no: null },
  };

  it("includes the host registration number resolved from the roster", () => {
    const msg = composeSosMessage({
      senderName: "Sender",
      senderReg: "24MIC0001",
      ride,
      hostReg: "24MIC9999",
      departed: true,
      location: { lat: 16.5, lng: 80.5, accuracy: 12 },
    });
    expect(msg).toContain("Ride Host: Host Name (24MIC9999)");
    expect(msg).toContain("[EMERGENCY SOS ALERT] from Sender (24MIC0001)");
    expect(msg).toContain("Destination: Airport");
  });

  it("falls back to creator.reg_no when present on the ride", () => {
    const msg = composeSosMessage({
      senderName: "Sender",
      ride: { ...ride, creator: { display_name: "Host Name", reg_no: "24MIC1111" } },
      departed: false,
      location: null,
    });
    expect(msg).toContain("Ride Host: Host Name (24MIC1111)");
    expect(msg).toContain("may not have boarded yet");
  });

  it("location-only SOS claims no ride and no host", () => {
    const msg = composeSosMessage({
      senderName: "Sender",
      ride: null,
      departed: false,
      location: null,
    });
    expect(msg).toContain("location-only");
    expect(msg).not.toContain("Ride Host:");
  });
});

describe("mapDbConstraintError (fresh security guards)", () => {
  it("maps the new DB guard errors to specific messages", () => {
    expect(
      mapDbConstraintError({ message: 'new row violates check constraint "check_loops_broadcast_no_pii"' }, "x")
    ).toMatch(/phone number or email/);
    expect(
      mapDbConstraintError({ message: "Female-only cannot be turned off after other members have joined this ride." }, "x")
    ).toMatch(/can't be turned off/);
    expect(
      mapDbConstraintError({ message: 'duplicate key value violates unique constraint "profiles_reg_no_lower_key"' }, "x")
    ).toMatch(/already claimed/);
  });
});
