import type { Catalog, SearchPage, SearchDetail, SearchFilters, Car, SseEvent } from "@cars-webscrapper/shared";
import { HttpError } from "./loadError.js";

// `cursor` is the `nextCursor` of the previous page; without it the newest page is returned
export async function listSearches(cursor?: number): Promise<SearchPage> {
  const res = await fetch(cursor === undefined ? "/searches" : `/searches?cursor=${cursor}`);
  if (!res.ok) throw new HttpError(res.status);
  return res.json();
}

export async function getSearch(id: number): Promise<SearchDetail & { cars: Car[] }> {
  const res = await fetch(`/searches/${id}`);
  if (!res.ok) throw new HttpError(res.status);
  return res.json();
}

export async function getCatalog(): Promise<Catalog> {
  const res = await fetch("/catalog");
  if (!res.ok) throw new Error(`No se pudo cargar el catálogo (HTTP ${res.status})`);
  return res.json();
}

// `signal` cancels the request: fetch and reader.read() then reject with an AbortError
export async function streamSearch(
  filters: SearchFilters,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/searches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(filters),
    signal: signal ?? null,
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `La búsqueda falló (HTTP ${res.status})`);
  }

  if (!res.body) throw new Error("El servidor no envió resultados");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";

    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith("data:")) continue;
      const event = parseEvent(line.slice(5).trim());
      if (event) onEvent(event);
    }
  }
}

// Returns null for a malformed chunk, so the caller skips it and keeps reading
function parseEvent(data: string): SseEvent | null {
  try {
    return JSON.parse(data) as SseEvent;
  } catch (err) {
    console.warn("Se descartó un evento mal formado de la búsqueda", data, err);
    return null;
  }
}
