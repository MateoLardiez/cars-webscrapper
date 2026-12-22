export interface Car {
  id: number;
  searchId: number;
  name: string;
  model: string | null;
  year: number | null;
  km: number | null;
  priceOriginal: number | null;
  currencyOriginal: string | null;
  priceUsd: number | null;
  transmission: string | null;
  color: string | null;
  characteristics: string | null;
  link: string;
  /** Id of the site the car came from ("kavak"). Null for searches saved before the form existed. */
  site: string | null;
  savedAt: string;
}

/** What the user asks for in the search form. Null or an empty list means "any". */
export interface SearchFilters {
  minPriceUsd: number | null;
  maxPriceUsd: number | null;
  minKm: number | null;
  maxKm: number | null;
  minYear: number | null;
  maxYear: number | null;
  transmission: "manual" | "automatic" | null;
  includeColors: string[];
  excludeColors: string[];
  /** Canonical names from the catalog. A model needs a brand. */
  brand: string | null;
  model: string | null;
}

export interface CatalogModel {
  name: string;
  aliases: string[];
  // Regex for the versions written instead of the name ("C250"), matched against
  // the start of the normalized text
  pattern?: string;
}

export interface CatalogBrand {
  name: string;
  aliases: string[];
  models: CatalogModel[];
}

export interface Catalog {
  brands: CatalogBrand[];
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
}

export interface Search {
  id: number;
  createdAt: string;
  /** What was asked: a summary of the form filters, or the free text of an old search. */
  query: string;
  /** Empty for searches made with the form (they run on every site). */
  sourceUrl: string;
  status: "running" | "done" | "failed" | "timeout";
  failureReason: string | null;
  durationMs: number | null;
  carsFound: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  costUsd: number | null;
}

/** One page of the history, newest first. `nextCursor` is the id to pass as `cursor` for the next page, or null on the last one. */
export interface SearchPage {
  searches: Search[];
  nextCursor: number | null;
}

/** One search with what it asked for and what each site returned. */
export interface SearchDetail extends Search {
  /** Null for searches saved before the filters were stored. */
  filters: SearchFilters | null;
  /** Empty for searches saved before the per-site results were stored. */
  sites: SiteStatus[];
}

export interface SiteStatus {
  site: string;
  /** "pending" until the site starts, so the user sees every site from the first moment */
  status: "pending" | "running" | "done" | "failed";
  carsFound: number;
  /** Listings whose page could not be read, even on a second try: they may be missing */
  unreadable: number;
  /** Listings skipped only because a field the search filters on is unknown */
  missingData: number;
  /** Why the site failed. Null otherwise. */
  reason: string | null;
  /** Present on a done site that stopped before reading every results page: its cars are partial. */
  truncated?: true;
}

/**
 * Failure reason of a cancelled search and of the sites it cut. The search is stored as
 * "failed" with this text, which is how it is told apart from a real failure.
 */
export const CANCELLED_REASON = "Cancelada";

/** Display name of each site, by the id its adapter uses. */
const SITE_NAMES = new Map<string, string>([
  ["kavak", "Kavak"],
  ["carone", "CarOne"],
  ["grupoquijada", "Grupo Quijada"],
  ["avec", "AVEC"],
  ["autocity", "Autocity"],
  ["autonorte", "Autonorte Pilar"],
  ["tutecars", "TuteCars"],
  ["kansai", "Toyota Kansai"],
  ["giroautomotor", "Giro Automotor"],
  ["sanblas", "San Blas Auto"],
  ["caballito", "Caballito Automotores"],
  ["autopremium", "Autopremium"],
]);

/** The name to show for a site id. An id with no name (a new site) is shown as it is. */
export function siteName(id: string): string {
  return SITE_NAMES.get(id) ?? id;
}

/** Largest price (USD) and km a search accepts. Above them a number is a typo, not a search. */
export const MAX_PRICE_USD = 100_000_000;
export const MAX_KM = 10_000_000;

/** The colors the search form offers and the API accepts, in the order the form shows them. */
export const PALETTE_COLORS = [
  "blanco",
  "negro",
  "gris",
  "plata",
  "rojo",
  "azul",
  "verde",
  "amarillo",
  "naranja",
  "marrón",
  "beige",
  "bordó",
] as const;

export type PaletteColor = (typeof PALETTE_COLORS)[number];

export type SseEvent =
  /** First event of a search, so the client can read it back if it closes the stream. */
  | { type: "search_started"; searchId: number }
  /** Something that happened while reading a site: page totals, unread listings, partial results. */
  | { type: "detail"; text: string; site?: string }
  /** A page or a batch of listings about to be requested from a site. */
  | { type: "request"; text: string; site?: string }
  | { type: "car_saved"; car: Car }
  | ({ type: "site_status" } & SiteStatus)
  | { type: "extraction_failed"; reason: string }
  | { type: "done"; carsFound: number; durationMs: number; usage: UsageSummary | null };

/** The events that are activity of a search, shown to the user. */
export type FeedEvent = Exclude<SseEvent, { type: "search_started" }>;
