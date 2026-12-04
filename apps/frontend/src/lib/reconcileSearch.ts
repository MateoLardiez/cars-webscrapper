import type { Car, SearchDetail } from "@cars-webscrapper/shared";
import { isCancelledSearch } from "./searchStatus.js";

export type SavedSearch = SearchDetail & { cars: Car[] };

export interface FinalView {
  status: "done" | "failed" | "cancelled";
  summary: { carsFound: number; durationMs: number } | null;
  failure: string | null;
}

function isClosed(response: unknown): response is SavedSearch {
  if (typeof response !== "object" || response === null || !("status" in response)) return false;
  const { status } = response;
  return status === "done" || status === "failed" || status === "timeout";
}

// The backend needs a moment to notice that the stream closed and to close the search,
// so it is read until it is no longer running. Null if that never happens.
export async function waitForClosedSearch(
  load: () => Promise<unknown>,
  { attempts = 20, delayMs = 500 }: { attempts?: number; delayMs?: number } = {}
): Promise<SavedSearch | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await load();
      if (isClosed(response)) return response;
    } catch {
      // A failed read is retried like a search that is still running
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return null;
}

// What the live view has to show for a stored search, so it matches the history
export function finalViewOf(search: SavedSearch): FinalView {
  if (isCancelledSearch(search)) return { status: "cancelled", summary: null, failure: null };
  if (search.status === "done") {
    const summary = { carsFound: search.carsFound, durationMs: search.durationMs ?? 0 };
    return { status: "done", summary, failure: null };
  }
  return { status: "failed", summary: null, failure: search.failureReason };
}
