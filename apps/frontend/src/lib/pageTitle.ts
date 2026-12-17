import type { SearchDetail } from "@cars-webscrapper/shared";

const APP_NAME = "Autos Scraper";

export function pageTitle(page: string): string {
  return `${page} · ${APP_NAME}`;
}

type DetailState =
  | { status: "loading" | "missing" | "error" }
  | { status: "loaded"; data: Pick<SearchDetail, "id" | "query"> };

// A null id is always "missing", so the other states have a number to show
export function searchDetailTitle(state: DetailState, id: number | null): string {
  if (state.status === "missing") return "Búsqueda no encontrada";
  if (state.status === "loaded") return `Búsqueda #${state.data.id}: ${state.data.query}`;
  return `Búsqueda #${id}`;
}
