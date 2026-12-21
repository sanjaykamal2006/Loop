import { describe, it, expect } from "vitest";
import {
  COMMON_PLACES,
  canonicalPlaceLabel,
  isCommonPlaceLabel,
  matchCommonPlace,
  normalizePlaceText,
  placeMatchesQuery,
  placeSearchTerms,
} from "@/lib/places";
import { formatLocation } from "@/lib/locationFormatter";
import { expandSearchTerms, loopMatchesSearchQuery } from "@/lib/loopFeed";
import type { Loop } from "@/lib/types";

describe("common places list", () => {
  it("has unique ids, labels and normalized aliases", () => {
    const ids = COMMON_PLACES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const seen = new Map<string, string>();
    for (const place of COMMON_PLACES) {
      for (const term of [place.label, ...place.aliases]) {
        const key = normalizePlaceText(term);
        // An alias may repeat its own label's normalization, never
        // another place's term (that would make matching ambiguous).
        if (seen.has(key)) expect(seen.get(key)).toBe(place.id);
        seen.set(key, place.id);
      }
    }
  });

  it("keeps the canonical strings the app already stored", () => {
    const labels = COMMON_PLACES.map((p) => p.label);
    for (const expected of [
      "VIT-AP Campus",
      "Vijayawada Railway Station",
      "Vijayawada Bus Stand",
      "Airport",
      "Guntur Railway Station",
      "Amaravati",
      "Mangalagiri",
      "Tenali",
      "Hyderabad",
      "RGIA Hyderabad Airport",
    ]) {
      expect(labels).toContain(expected);
    }
  });
});

describe("matchCommonPlace / canonicalPlaceLabel", () => {
  it("matches labels and aliases exactly, punctuation-insensitively", () => {
    expect(matchCommonPlace("bza")?.label).toBe("Vijayawada Railway Station");
    expect(matchCommonPlace("PNBS")?.label).toBe("Vijayawada Bus Stand");
    expect(matchCommonPlace("gannavaram")?.label).toBe("Airport");
    expect(matchCommonPlace("VIT AP Campus")?.label).toBe("VIT-AP Campus");
    expect(matchCommonPlace("secretariat")?.label).toBe("Secretariat, Velagapudi");
    expect(matchCommonPlace("Velagapudi")?.label).toBe("Secretariat, Velagapudi");
    expect(matchCommonPlace("main gate")?.label).toBe("VIT-AP Main Gate");
    expect(matchCommonPlace("gate 2")?.label).toBe("Campus Gate 2");
  });

  it("does not swallow distinct places or free text", () => {
    expect(matchCommonPlace("Vijayawada")?.label).toBe("Vijayawada");
    expect(matchCommonPlace("Guntur")?.label).toBe("Guntur");
    expect(matchCommonPlace("Hyderabad")?.label).toBe("Hyderabad");
    expect(matchCommonPlace("hyderabad airport")?.label).toBe("RGIA Hyderabad Airport");
    expect(matchCommonPlace("Hostel D")).toBeNull();
    expect(matchCommonPlace("Some Street, Vijayawada")).toBeNull();
    expect(matchCommonPlace("")).toBeNull();
    expect(matchCommonPlace(null)).toBeNull();
  });

  it("canonicalises exact inputs but leaves search-only aliases to the formatter", () => {
    expect(canonicalPlaceLabel("campus")).toBe("VIT-AP Campus");
    expect(canonicalPlaceLabel("bza station")).toBe("Vijayawada Railway Station");
    expect(canonicalPlaceLabel("pvp")).toBe("PVP Mall");
    // "vitap" searches campus rides but formats to VIT-AP, as before.
    expect(canonicalPlaceLabel("vitap")).toBeNull();
    expect(formatLocation("vitap")).toBe("VIT-AP");
    expect(formatLocation("campus")).toBe("VIT-AP Campus");
    expect(formatLocation("main gate")).toBe("VIT-AP Main Gate");
    expect(formatLocation("secretariat")).toBe("Secretariat, Velagapudi");
    expect(formatLocation("tadepalli")).toBe("Tadepalli");
    // Free text is untouched apart from the existing cleanup.
    expect(formatLocation("hostel d")).toBe("Hostel D");
  });

  it("recognises canonical labels for the picker", () => {
    expect(isCommonPlaceLabel("Airport")).toBe(true);
    expect(isCommonPlaceLabel("vit-ap campus")).toBe(true);
    expect(isCommonPlaceLabel("bza")).toBe(false);
    expect(isCommonPlaceLabel("")).toBe(false);
  });
});

describe("place search", () => {
  it("expands a place query to label + aliases, sanitized for PostgREST", () => {
    const terms = expandSearchTerms("bza");
    expect(terms).toContain("Vijayawada Railway Station");
    expect(terms).toContain("vijayawada station");
    const secretariat = expandSearchTerms("Secretariat, Velagapudi");
    expect(secretariat).toContain("secretariat");
    expect(secretariat).toContain("velagapudi");
    // No term may carry PostgREST or-filter syntax.
    for (const term of [...terms, ...secretariat]) {
      expect(term).not.toMatch(/[,()*%_]/);
    }
    expect(placeSearchTerms("not a place")).toEqual([]);
  });

  it("matches canonical and legacy endpoints both ways", () => {
    expect(placeMatchesQuery("Vijayawada Railway Station", "bza")).toBe(true);
    expect(placeMatchesQuery("BZA", "Vijayawada Railway Station")).toBe(true);
    expect(placeMatchesQuery("Campus", "vitap")).toBe(true);
    expect(placeMatchesQuery("VIT-AP Campus", "campus")).toBe(true);
    expect(placeMatchesQuery("Secretariat", "velagapudi")).toBe(true);
    expect(placeMatchesQuery("Main Gate", "VIT-AP Main Gate")).toBe(true);
  });

  it("keeps substring behaviour and does not over-match", () => {
    // City query still finds station rides (server ilike does too).
    expect(placeMatchesQuery("Vijayawada Railway Station", "Vijayawada")).toBe(true);
    expect(placeMatchesQuery("RGIA Hyderabad Airport", "airport")).toBe(true);
    // Station alias does not pull in plain city rides, and vice versa.
    expect(placeMatchesQuery("Vijayawada", "bza")).toBe(false);
    expect(placeMatchesQuery("Guntur", "gnt station")).toBe(false);
    expect(placeMatchesQuery("Airport", "hyderabad airport")).toBe(false);
    // Free-text endpoints: plain substring, as before.
    expect(placeMatchesQuery("Hostel D Block", "hostel")).toBe(true);
    expect(placeMatchesQuery("Hostel D Block", "airport")).toBe(false);
  });

  it("loopMatchesSearchQuery uses canonical/alias place matching", () => {
    const base = {
      id: "l1",
      creator_id: "host",
      departure_time: new Date(Date.now() + 3600000).toISOString(),
      participants_limit: 4,
      status: "open",
      created_at: new Date().toISOString(),
    } as Loop;
    const legacy = { ...base, start_point: "Campus", destination: "BZA" };
    expect(loopMatchesSearchQuery(legacy, "Vijayawada Railway Station")).toBe(true);
    expect(loopMatchesSearchQuery(legacy, "vitap")).toBe(true);
    expect(loopMatchesSearchQuery(legacy, "pnbs")).toBe(false);
    const canonical = { ...base, start_point: "VIT-AP Campus", destination: "Airport" };
    expect(loopMatchesSearchQuery(canonical, "gannavaram")).toBe(true);
    expect(loopMatchesSearchQuery(canonical, "vga")).toBe(true);
  });
});
