import { z } from "zod";
import { MAX_KM, MAX_PRICE_USD, type SearchFilters } from "@cars-webscrapper/shared";
import { canonicalBrand, canonicalModel } from "./catalog.js";
import { canonicalColor } from "./colors.js";

const amount = z.number().nonnegative().nullable().default(null);
const colors = z.array(z.string().trim().min(1)).default([]);

// Strict: a misspelled filter (maxPrice instead of maxPriceUsd) would otherwise be dropped and
// the search would run unfiltered on every site
const RequestSchema = z.strictObject({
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

// Kilometers and years are whole numbers. Checked here, not in the schema, so the message names the field.
function notWholeError(label: string, values: Array<number | null>): string | null {
  return values.some((value) => value !== null && !Number.isInteger(value)) ? `${label}: debe ser un número entero` : null;
}

// Caps are checked here too, so the message names the field instead of the internal key
function capError(label: string, values: Array<number | null>, max: number): string | null {
  return values.some((value) => value !== null && value > max)
    ? `${label}: no puede ser mayor que ${max.toLocaleString("es-AR")}`
    : null;
}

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
// A Set drops repeats, so "rojo" and "roja" are stored once.
function paletteColors(names: string[]): { ok: true; colors: string[] } | { ok: false; error: string } {
  const colors = new Set<string>();
  for (const name of names) {
    const color = canonicalColor(name);
    if (color === null) return { ok: false, error: `Color desconocido: ${name}` };
    colors.add(color);
  }
  return { ok: true, colors: [...colors] };
}

// Validates the body of POST /searches and turns brand, model and colors into catalog names
export function parseSearchRequest(body: unknown): SearchRequestResult {
  // The locale is passed per parse: it leaves the messages of other schemas as they are
  const parsed = RequestSchema.safeParse(body, { error: z.locales.es().localeError });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") {
      return { ok: false, error: `Filtros desconocidos: ${issue.keys.join(", ")}` };
    }
    return { ok: false, error: `Filtros inválidos: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim() };
  }
  const filters: SearchFilters = parsed.data;

  const error =
    notWholeError("Kilometraje", [filters.minKm, filters.maxKm]) ??
    notWholeError("Año", [filters.minYear, filters.maxYear]) ??
    capError("Precio", [filters.minPriceUsd, filters.maxPriceUsd], MAX_PRICE_USD) ??
    capError("Kilometraje", [filters.minKm, filters.maxKm], MAX_KM) ??
    rangeError("Precio", filters.minPriceUsd, filters.maxPriceUsd) ??
    rangeError("Kilometraje", filters.minKm, filters.maxKm) ??
    yearRangeError(filters.minYear, filters.maxYear) ??
    rangeError("Año", filters.minYear, filters.maxYear);
  if (error !== null) return { ok: false, error };

  const include = paletteColors(filters.includeColors);
  if (!include.ok) return include;
  const exclude = paletteColors(filters.excludeColors);
  if (!exclude.ok) return exclude;
  // The request asks for and against the same color, so it cannot mean what the user wants: reject it
  // rather than guess which side wins
  const contradictory = include.colors.filter((color) => exclude.colors.includes(color));
  if (contradictory.length > 0) {
    return { ok: false, error: `Colores incluidos y excluidos a la vez: ${contradictory.join(", ")}` };
  }
  filters.includeColors = include.colors;
  filters.excludeColors = exclude.colors;

  if (filters.model !== null && filters.brand === null) {
    return { ok: false, error: "Para filtrar por modelo hay que elegir una marca" };
  }
  if (filters.brand !== null) {
    const brand = canonicalBrand(filters.brand);
    if (brand === null) return { ok: false, error: `Marca desconocida: ${filters.brand}` };
    filters.brand = brand;
    if (filters.model !== null) {
      const model = canonicalModel(brand, filters.model);
      if (model === null) return { ok: false, error: `Modelo desconocido de ${brand}: ${filters.model}` };
      filters.model = model;
    }
  }
  return { ok: true, filters };
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

export type ListQueryResult =
  | { ok: true; limit: number; cursor: number | null }
  | { ok: false; error: string };

// Validates ?limit and ?cursor of GET /searches. A repeated parameter arrives as an array, so
// anything that is not a plain string is rejected.
export function parseListQuery(query: { limit?: unknown; cursor?: unknown }): ListQueryResult {
  let limit = DEFAULT_PAGE_SIZE;
  if (query.limit !== undefined) {
    const parsed = typeof query.limit === "string" ? parseSearchId(query.limit) : null;
    if (parsed === null || parsed > MAX_PAGE_SIZE) {
      return { ok: false, error: `Límite inválido: debe ser un entero entre 1 y ${MAX_PAGE_SIZE}` };
    }
    limit = parsed;
  }
  let cursor: number | null = null;
  if (query.cursor !== undefined) {
    cursor = typeof query.cursor === "string" ? parseSearchId(query.cursor) : null;
    if (cursor === null) return { ok: false, error: "Cursor inválido" };
  }
  return { ok: true, limit, cursor };
}

// Turns the :id of GET /searches/:id into a positive integer, or null if it is not one.
// The regex rejects "abc", "-1", "1.5" and "" before Number() runs, so NaN never reaches Prisma.
export function parseSearchId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
