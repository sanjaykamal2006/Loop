/**
 * Structured chat cards (security round B3).
 *
 * A message renders as an official-looking card ONLY when the database
 * stored it as a structured kind with a validated payload (20261138
 * guard_message_kind: host_update = host only, return_trip = sender's
 * own reversed-route ride, location_pin = sane coordinates). Typed text
 * that merely looks like a card — a `[return_loop:<uuid>]` marker, a
 * maps URL, an "[Update] Ride updated by host" prefix — is plain text
 * and renders as a plain bubble, whoever typed it.
 */

export type MessageKind = "text" | "host_update" | "return_trip" | "location_pin";

export interface MessagePayload {
  return_loop_id?: string;
  lat?: number;
  lng?: number;
}

export interface CardMessage {
  kind?: string | null;
  payload?: MessagePayload | null;
  content?: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Return-ride card data, or null unless DB-structured and well-formed. */
export function returnTripCard(
  msg: CardMessage
): { returnLoopId: string } | null {
  if (msg.kind !== "return_trip") return null;
  const id = msg.payload?.return_loop_id;
  if (typeof id !== "string" || !UUID_RE.test(id)) return null;
  return { returnLoopId: id };
}

/** Location-pin card data, or null unless DB-structured and sane. */
export function locationPinCard(
  msg: CardMessage
): { lat: number; lng: number; mapsUrl: string } | null {
  if (msg.kind !== "location_pin") return null;
  const lat = msg.payload?.lat;
  const lng = msg.payload?.lng;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return {
    lat,
    lng,
    mapsUrl: `https://maps.google.com/maps?q=${lat},${lng}`,
  };
}

/** True for a DB-validated host announcement (sender was the host). */
export function isHostUpdateCard(msg: CardMessage): boolean {
  return msg.kind === "host_update";
}

/** Any structured (non-editable) card message. */
export function isStructuredCard(msg: CardMessage): boolean {
  return (
    isHostUpdateCard(msg) ||
    returnTripCard(msg) !== null ||
    locationPinCard(msg) !== null
  );
}
