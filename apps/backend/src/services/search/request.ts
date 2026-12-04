import { z } from "zod";
import type { SearchFilters } from "@cars-webscrapper/shared";
import { canonicalBrand, canonicalModel } from "./catalog.js";
import { canonicalColor } from "./colors.js";

const amount = z.number().nonnegative().nullable().default(null);
const colors = z.array(z.string().trim().min(1)).default([]);

const RequestSchema = z.object({
  minPriceUsd: amount,
  maxPriceUsd: amount,
  minKm: amount,
  maxKm: amount,
  minYear: amount,
  maxYear: amount,
  transmission: z.enum(["manual", "automatic"]).nullable().default(null),
  includeColors: colors,
  excludeColors: colors,
  brand: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
});

export type SearchRequestResult = { ok: true; filters: SearchFilters } | { ok: false; error: string };

function rangeError(label: string, min: number | null, max: number | null): string | null {
  return min !== null && max !== null && min > max ? `${label}: el mínimo es mayor que el máximo` : null;
}

// Cars from 1900 on, and up to next year (cars are listed ahead of time)
const MIN_YEAR = 1900;

function yearRangeError(min: number | null, max: number | null): string | null {
  const maxYear = new Date().getFullYear() + 1;
  const outOfRange = (year: number | null) => year !== null && (year < MIN_YEAR || year > maxYear);
  return outOfRange(min) || outOfRange(max) ? `Año: debe estar entre ${MIN_YEAR} y ${maxYear}` : null;
}

// Maps each color to its palette name ("plateado" becomes "plata"). A color outside the palette
// would match no listing, so it is an error instead of a filter that silently does nothing.
function paletteColors(names: string[]): { ok: true; colors: string[] } | { ok: false; error: string } {
  const colors: string[] = [];
  for (const name of names) {
    const color = canonicalColor(name);
    if (color === null) return { ok: false, error: `Unknown color: ${name}` };
    colors.push(color);
  }
  return { ok: true, colors };
}

// Validates the body of POST /searches and turns brand, model and colors into catalog names
export function parseSearchRequest(body: unknown): SearchRequestResult {
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `Invalid filters: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim() };
  }
  const filters: SearchFilters = parsed.data;

  const error =
    rangeError("Precio", filters.minPriceUsd, filters.maxPriceUsd) ??
    rangeError("Kilometraje", filters.minKm, filters.maxKm) ??
    yearRangeError(filters.minYear, filters.maxYear) ??
    rangeError("Año", filters.minYear, filters.maxYear);
  if (error !== null) return { ok: false, error };

  const include = paletteColors(filters.includeColors);
  if (!include.ok) return include;
  const exclude = paletteColors(filters.excludeColors);
  if (!exclude.ok) return exclude;
  filters.includeColors = include.colors;
  filters.excludeColors = exclude.colors;

  if (filters.model !== null && filters.brand === null) {
    return { ok: false, error: "A model needs a brand" };
  }
  if (filters.brand !== null) {
    const brand = canonicalBrand(filters.brand);
    if (brand === null) return { ok: false, error: `Unknown brand: ${filters.brand}` };
    filters.brand = brand;
    if (filters.model !== null) {
      const model = canonicalModel(brand, filters.model);
      if (model === null) return { ok: false, error: `Unknown model for ${brand}: ${filters.model}` };
      filters.model = model;
    }
  }
  return { ok: true, filters };
}

// Turns the :id of GET /searches/:id into a positive integer, or null if it is not one.
// The regex rejects "abc", "-1", "1.5" and "" before Number() runs, so NaN never reaches Prisma.
export function parseSearchId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
