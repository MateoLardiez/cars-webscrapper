import type { SearchFilters } from "@cars-webscrapper/shared";

// The form keeps what the user typed as text, so a half-typed number is not lost
export interface SearchForm {
  minPrice: string;
  maxPrice: string;
  minKm: string;
  maxKm: string;
  minYear: string;
  maxYear: string;
  transmission: "any" | "manual" | "automatic";
  brand: string;
  model: string;
  includeColors: string[];
  excludeColors: string[];
}

export const EMPTY_FORM: SearchForm = {
  minPrice: "",
  maxPrice: "",
  minKm: "",
  maxKm: "",
  minYear: "",
  maxYear: "",
  transmission: "any",
  brand: "",
  model: "",
  includeColors: [],
  excludeColors: [],
};

export function isEmptyForm(form: SearchForm): boolean {
  return (Object.keys(EMPTY_FORM) as (keyof SearchForm)[]).every((key) => {
    const value = form[key];
    return Array.isArray(value) ? value.length === 0 : value === EMPTY_FORM[key];
  });
}

function toNumber(text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function formToFilters(form: SearchForm): SearchFilters {
  const brand = form.brand || null;
  return {
    minPriceUsd: toNumber(form.minPrice),
    maxPriceUsd: toNumber(form.maxPrice),
    minKm: toNumber(form.minKm),
    maxKm: toNumber(form.maxKm),
    minYear: toNumber(form.minYear),
    maxYear: toNumber(form.maxYear),
    transmission: form.transmission === "any" ? null : form.transmission,
    includeColors: form.includeColors,
    excludeColors: form.excludeColors,
    brand,
    // A model only makes sense inside a brand
    model: brand === null ? null : form.model || null,
  };
}

function toText(value: number | null): string {
  return value === null ? "" : String(value);
}

// The inverse of formToFilters, to fill the form with the filters of a saved search
export function filtersToForm(filters: SearchFilters): SearchForm {
  return {
    minPrice: toText(filters.minPriceUsd),
    maxPrice: toText(filters.maxPriceUsd),
    minKm: toText(filters.minKm),
    maxKm: toText(filters.maxKm),
    minYear: toText(filters.minYear),
    maxYear: toText(filters.maxYear),
    transmission: filters.transmission ?? "any",
    brand: filters.brand ?? "",
    model: filters.model ?? "",
    includeColors: filters.includeColors,
    excludeColors: filters.excludeColors,
  };
}

/** Router state that asks the search page to open with these filters. */
export interface RepeatSearchState {
  filters: SearchFilters;
}

export function repeatSearchState(filters: SearchFilters): RepeatSearchState {
  return { filters };
}

// The router state is untyped: anything without filters asks for nothing
function filtersFromState(state: unknown): SearchFilters | null {
  if (typeof state !== "object" || state === null) return null;
  return (state as Partial<RepeatSearchState>).filters ?? null;
}

/** The latest search of this session. Filters are null until one is launched. */
interface LatestSearch {
  running: boolean;
  filters: SearchFilters | null;
}

// What the form shows when the search page opens. A running search wins over a repeated one:
// the form is locked and has to describe what is being searched.
export function openingForm(state: unknown, latest: LatestSearch): SearchForm {
  const repeated = latest.running ? null : filtersFromState(state);
  const filters = repeated ?? latest.filters;
  return filters ? filtersToForm(filters) : EMPTY_FORM;
}

// Cars from 1900 on, and up to next year (cars are listed ahead of time)
export const MIN_YEAR = 1900;
export function maxYear(): number {
  return new Date().getFullYear() + 1;
}

// One message per group of fields, in Spanish for the user. Null means the group is fine.
export interface FormErrors {
  price: string | null;
  km: string | null;
  year: string | null;
}

// Checks every group at once, so the user can fix all of them in one pass
export function formErrors(form: SearchForm): FormErrors {
  return {
    price: rangeError("Precio", form.minPrice, form.maxPrice),
    km: rangeError("Kilometraje", form.minKm, form.maxKm),
    year: yearError(form.minYear, form.maxYear),
  };
}

export function hasFormErrors(errors: FormErrors): boolean {
  return Object.values(errors).some((message) => message !== null);
}

function rangeError(label: string, minText: string, maxText: string): string | null {
  const min = toNumber(minText);
  const max = toNumber(maxText);
  if ((min !== null && min < 0) || (max !== null && max < 0)) return `${label}: no puede ser negativo`;
  if (min !== null && max !== null && min > max) return `${label}: el mínimo es mayor que el máximo`;
  return null;
}

function yearError(minText: string, maxText: string): string | null {
  const outOfRange = (year: number | null) => year !== null && (year < MIN_YEAR || year > maxYear());
  if (outOfRange(toNumber(minText)) || outOfRange(toNumber(maxText))) {
    return `Año: debe estar entre ${MIN_YEAR} y ${maxYear()}`;
  }
  return rangeError("Año", minText, maxText);
}
