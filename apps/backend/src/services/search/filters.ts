import type { SearchFilters } from "@cars-webscrapper/shared";
import { normalizeName } from "./catalog.js";
import { canonicalColor, canonicalColors } from "./colors.js";

export type { SearchFilters };

// The fields filters look at. `priceUsd` is null when the price or its currency is unknown.
export interface ListingFacts {
  brand: string | null;
  model: string | null;
  year: number | null;
  km: number | null;
  priceUsd: number | null;
  transmission: string | null;
  color: string | null;
}

type Verdict = "pass" | "fail" | "unknown";

const normalize = normalizeName;

function inRange(value: number | null, min: number | null, max: number | null): Verdict {
  if (min === null && max === null) return "pass";
  if (value === null) return "unknown";
  if (min !== null && value < min) return "fail";
  if (max !== null && value > max) return "fail";
  return "pass";
}

// Brand and model arrive canonical from the adapters: compare the names
function sameName(value: string | null, wanted: string | null): Verdict {
  if (wanted === null) return "pass";
  if (value === null) return "unknown";
  return normalize(value) === normalize(wanted) ? "pass" : "fail";
}

// Maps a site's transmission text ("Automático", "CVT", "Manual"...) to one of two values.
// Null when the text says neither.
export function canonicalTransmission(value: string | null): "manual" | "automatic" | null {
  if (value === null) return null;
  const text = normalize(value);
  if (/autom|cvt|dsg|tiptronic/.test(text)) return "automatic";
  if (text.includes("manual") || text.includes("mecanic")) return "manual";
  return null;
}

function transmissionVerdict(value: string | null, wanted: SearchFilters["transmission"]): Verdict {
  if (wanted === null) return "pass";
  const canonical = canonicalTransmission(value);
  if (canonical === null) return "unknown";
  return canonical === wanted ? "pass" : "fail";
}

// Both sides go through the palette: the listing may name several colors ("Blanco, Negro")
// and the names asked for may be synonyms ("plateado").
// Unlike the other fields, an unknown color passes: many sites never publish it, and the
// UI marks those cars as unverified.
function colorVerdict(value: string | null, include: string[], exclude: string[]): Verdict {
  if (include.length === 0 && exclude.length === 0) return "pass";
  const colors = canonicalColors(value);
  if (colors === null) return "pass";
  const listed = (names: string[]) =>
    names.some((name) => {
      const color = canonicalColor(name);
      return color !== null && colors.includes(color);
    });
  if (listed(exclude)) return "fail";
  if (include.length > 0 && !listed(include)) return "fail";
  return "pass";
}

function verdicts(facts: ListingFacts, filters: SearchFilters): Verdict[] {
  return [
    sameName(facts.brand, filters.brand),
    sameName(facts.model, filters.model),
    inRange(facts.priceUsd, filters.minPriceUsd, filters.maxPriceUsd),
    inRange(facts.km, filters.minKm, filters.maxKm),
    inRange(facts.year, filters.minYear, filters.maxYear),
    transmissionVerdict(facts.transmission, filters.transmission),
    colorVerdict(facts.color, filters.includeColors, filters.excludeColors),
  ];
}

// Result cards show partial data: keep a card unless a known field fails.
export function isCandidate(facts: ListingFacts, filters: SearchFilters): boolean {
  return !verdicts(facts, filters).includes("fail");
}

// No field fails, but some filtered one is unknown: the only reason to skip it is missing data
export function onlyLacksData(facts: ListingFacts, filters: SearchFilters): boolean {
  const results = verdicts(facts, filters);
  return results.includes("unknown") && !results.includes("fail");
}

// Full listing: every filtered field must pass, and all but the color must be known.
// Better to skip than guess.
export function matchesFilters(facts: ListingFacts, filters: SearchFilters): boolean {
  return verdicts(facts, filters).every((verdict) => verdict === "pass");
}
