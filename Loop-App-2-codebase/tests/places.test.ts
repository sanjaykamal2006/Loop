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

  it("is exactly the 10 owner-kept places, in order", () => {
    expect(COMMON_PLACES.map((p) => p.label)).toEqual([
      "VIT-AP Campus",
      "Vijayawada Railway Station",
      "Vijayawada Bus Stand",
      "Vijayawada Airport",
      "Secretariat",
      "Mangalagiri",
      "Tadepalli",
      "Vijayawada",
      "PVP Mall",
      "Trendset Mall",
    ]);
  });
});

describe("matchCommonPlace / canonicalPlaceLabel", () => {
  it("matches labels and aliases exactly, punctuation-insensitively", () => {
    expect(matchCommonPlace("bza")?.label).toBe("Vijayawada Railway Station");
    expect(matchCommonPlace("PNBS")?.label).toBe("Vijayawada Bus Stand");
    expect(matchCommonPlace("gannavaram")?.label).toBe("Vijayawada Airport");
    expect(matchCommonPlace("airport")?.label).toBe("Vijayawada Airport");
    expect(matchCommonPlace("VIT AP Campus")?.label).toBe("VIT-AP Campus");
    expect(matchCommonPlace("secretariat")?.label).toBe("Secretariat");
    expect(matchCommonPlace("Velagapudi")?.label).toBe("Secretariat");
    expect(matchCommonPlace("Secretariat, Velagapudi")?.label).toBe("Secretariat");
    expect(matchCommonPlace("trendset")?.label).toBe("Trendset Mall");
    // Removed places are free text now, not common places.
    expect(matchCommonPlace("main gate")).toBeNull();
    expect(matchCommonPlace("gate 2")).toBeNull();
  });

  it("does not swallow distinct places or free text", () => {
    expect(matchCommonPlace("Vijayawada")?.label).toBe("Vijayawada");
    expect(matchCommonPlace("Guntur")).toBeNull();
    expect(matchCommonPlace("Hyderabad")).toBeNull();
    expect(matchCommonPlace("hyderabad airport")).toBeNull();
    expect(matchCommonPlace("Amaravati")).toBeNull();
    expect(matchCommonPlace("Tenali")).toBeNull();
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
    expect(formatLocation("main gate")).toBe("Main Gate");
    expect(formatLocation("secretariat")).toBe("Secretariat");
    expect(formatLocation("airport")).toBe("Vijayawada Airport");
    expect(formatLocation("trendset")).toBe("Trendset Mall");
    expect(formatLocation("tadepalli")).toBe("Tadepalli");
    // Free text is untouched apart from the existing cleanup.
    expect(formatLocation("hostel d")).toBe("Hostel D");
  });

  it("recognises canonical labels for the picker", () => {
    expect(isCommonPlaceLabel("Vijayawada Airport")).toBe(true);
    expect(isCommonPlaceLabel("Airport")).toBe(false);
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
    // Existing free-text rides still substring-match their own wording.
    expect(placeMatchesQuery("VIT-AP Main Gate", "main gate")).toBe(true);
  });

  it("keeps substring behaviour and does not over-match", () => {
    // City query still finds station rides (server ilike does too).
    expect(placeMatchesQuery("Vijayawada Railway Station", "Vijayawada")).toBe(true);
    expect(placeMatchesQuery("Airport", "Vijayawada Airport")).toBe(true);
    // Station alias does not pull in plain city rides, and vice versa.
    expect(placeMatchesQuery("Vijayawada", "bza")).toBe(false);
    expect(placeMatchesQuery("Vijayawada", "pnbs")).toBe(false);
    expect(placeMatchesQuery("Vijayawada Airport", "vijayawada railway station")).toBe(false);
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
    const canonical = { ...base, start_point: "VIT-AP Campus", destination: "Vijayawada Airport" };
    expect(loopMatchesSearchQuery(canonical, "gannavaram")).toBe(true);
    expect(loopMatchesSearchQuery(canonical, "vga")).toBe(true);
  });
});
