/**
 * Fixed common-place list for ride routes — exactly the 10 places the
 * owner kept (2026-12-22): VIT-AP Campus, Vijayawada Railway Station,
 * Vijayawada Bus Stand, Vijayawada Airport, Secretariat, Mangalagiri,
 * Tadepalli, Vijayawada, PVP Mall, Trendset Mall. Everything else is
 * free text ("Other — type your own"): existing rides/alerts stored
 * with other wording keep working as plain text, they just are not
 * offered in the picker and carry no aliases.
 *
 * `label` is the canonical string stored in loops.start_point /
 * loops.destination when a place is picked. `aliases` are search
 * terms: searching any alias finds rides stored under the label or
 * under a legacy alias (e.g. old rides stored as plain "Airport"
 * still match "Vijayawada Airport"). `canonicalAliases` (defaults to
 * `aliases`) are the exact inputs formatLocation rewrites to the
 * label; it is narrower where an alias is search-only — e.g. "vitap"
 * searches VIT-AP Campus rides but still formats to "VIT-AP".
 */

export interface CommonPlace {
  id: string;
  /** Canonical stored/displayed form. */
  label: string;
  /** Search terms that should find this place (label included implicitly). */
  aliases: readonly string[];
  /** Exact inputs canonicalised to `label`; defaults to `aliases`. */
  canonicalAliases?: readonly string[];
}

export const COMMON_PLACES: readonly CommonPlace[] = [
  {
    id: "vit-ap-campus",
    label: "VIT-AP Campus",
    aliases: ["vit-ap", "vitap", "vit ap", "campus"],
    canonicalAliases: ["vit ap campus", "vit campus", "campus"],
  },
  {
    id: "vijayawada-railway-station",
    label: "Vijayawada Railway Station",
    aliases: [
      "bza",
      "bza station",
      "bza stn",
      "bza railway station",
      "vja station",
      "vja railway station",
      "vijayawada station",
    ],
  },
  {
    id: "vijayawada-bus-stand",
    label: "Vijayawada Bus Stand",
    aliases: [
      "pnbs",
      "pnbs bus stand",
      "pandit nehru bus stand",
      "pandit nehru",
      "bus stand",
      "bus station",
      "vja bus stand",
    ],
  },
  {
    id: "vijayawada-airport",
    label: "Vijayawada Airport",
    // "airport" is the legacy stored label for this place.
    aliases: ["airport", "gannavaram", "gannavaram airport", "vga", "vga airport"],
  },
  {
    id: "secretariat",
    label: "Secretariat",
    // Legacy stored label was "Secretariat, Velagapudi".
    aliases: ["secretariat", "velagapudi", "secretariat velagapudi"],
  },
  { id: "mangalagiri", label: "Mangalagiri", aliases: [] },
  { id: "tadepalli", label: "Tadepalli", aliases: [] },
  { id: "vijayawada", label: "Vijayawada", aliases: ["vja"] },
  { id: "pvp-mall", label: "PVP Mall", aliases: ["pvp"] },
  { id: "trendset-mall", label: "Trendset Mall", aliases: ["trendset"] },
];

/** Lowercase, punctuation to spaces, whitespace collapsed. */
export function normalizePlaceText(input: string | null | undefined): string {
  return (input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function exactMatch(
  input: string | null | undefined,
  termsOf: (place: CommonPlace) => readonly string[]
): CommonPlace | null {
  const normalized = normalizePlaceText(input);
  if (!normalized) return null;
  for (const place of COMMON_PLACES) {
    if (normalizePlaceText(place.label) === normalized) return place;
    if (termsOf(place).some((term) => normalizePlaceText(term) === normalized)) {
      return place;
    }
  }
  return null;
}

/**
 * The common place an exact label/alias names, or null for free text.
 * Exact only: "Vijayawada" is the city, "Vijayawada Railway Station"
 * is the station, and neither swallows the other.
 */
export function matchCommonPlace(input: string | null | undefined): CommonPlace | null {
  return exactMatch(input, (place) => place.aliases);
}

/**
 * Canonical label for an exact common-place input, or null when the
 * input is free text (or a search-only alias like "vitap") that the
 * caller's own formatting should handle.
 */
export function canonicalPlaceLabel(input: string | null | undefined): string | null {
  const place = exactMatch(input, (p) => p.canonicalAliases ?? p.aliases);
  return place ? place.label : null;
}

/** True when the value is exactly a common place's canonical label. */
export function isCommonPlaceLabel(input: string | null | undefined): boolean {
  const normalized = normalizePlaceText(input);
  return (
    normalized.length > 0 &&
    COMMON_PLACES.some((place) => normalizePlaceText(place.label) === normalized)
  );
}

/**
 * Search terms for a query that exactly names a common place: the
 * label plus every alias, so the server substring search finds rides
 * stored under any of them (canonical or legacy free text). Empty
 * when the query is not a common place.
 */
export function placeSearchTerms(query: string | null | undefined): string[] {
  const place = matchCommonPlace(query);
  if (!place) return [];
  return [place.label, ...place.aliases];
}

/**
 * Does a stored route endpoint match a search query? True when both
 * name the same common place (canonical or legacy alias, either way),
 * or when the query is a plain substring of the stored text — the
 * free-text behaviour existing rides already had.
 */
export function placeMatchesQuery(
  stored: string | null | undefined,
  query: string | null | undefined
): boolean {
  const storedNorm = normalizePlaceText(stored);
  const queryNorm = normalizePlaceText(query);
  if (!storedNorm || !queryNorm) return false;
  const storedPlace = matchCommonPlace(stored);
  const queryPlace = matchCommonPlace(query);
  if (storedPlace && queryPlace && storedPlace.id === queryPlace.id) return true;
  // Substring still applies across places: "Vijayawada" finds the
  // station/bus-stand/airport rides, as server search does.
  return storedNorm.includes(queryNorm);
}
