import type { FeedEvent, SseEvent } from "@cars-webscrapper/shared";
import { finalViewOf, waitForClosedSearch, type FinalView, type SavedSearch } from "./reconcileSearch.js";

export const CONNECTION_LOST_REASON = "Se perdió la conexión con el servidor";

interface Options {
  stream: (onEvent: (event: SseEvent) => void) => Promise<void>;
  load: (searchId: number) => Promise<unknown>;
  signal: AbortSignal;
  onEvent: (event: FeedEvent) => void;
  // The stream ended without a final event: no more news of the sites will arrive
  onConnectionLost: () => void;
  onCancel: () => void;
  wait?: Parameters<typeof waitForClosedSearch>[1];
}

export interface Ending {
  // Null when the search could not be read back: the live results are all there is
  saved: SavedSearch | null;
  view: FinalView;
}

// Runs a search stream to its end. Null if a final event arrived, so there is nothing left
// to show. Otherwise the search was cancelled or cut off, and what the backend stored wins.
export async function followSearch({
  stream,
  load,
  signal,
  onEvent,
  onConnectionLost,
  onCancel,
  wait,
}: Options): Promise<Ending | null> {
  let searchId: number | null = null;
  let finished = false;
  let failure = CONNECTION_LOST_REASON;
  // Set when onEvent throws: that is a bug in the UI, not a lost connection, so it is not swallowed
  const handler: { thrown: boolean; error: unknown } = { thrown: false, error: undefined };

  try {
    await stream((event) => {
      // Only needed to read the search back, it is not activity to show
      if (event.type === "search_started") {
        searchId = event.searchId;
        return;
      }
      if (event.type === "done" || event.type === "extraction_failed") finished = true;
      try {
        onEvent(event);
      } catch (error) {
        handler.thrown = true;
        handler.error = error;
        throw error;
      }
    });
  } catch (err) {
    if (handler.thrown) throw handler.error;
    // A request the backend rejected says why. A TypeError is the network failing.
    if (searchId === null && err instanceof Error && !(err instanceof TypeError)) failure = err.message;
  }
  if (finished) return null;

  if (signal.aborted) {
    onCancel();
  } else {
    onConnectionLost();
    // The user can still cancel while the search is being read back
    signal.addEventListener("abort", onCancel, { once: true });
  }

  const id: number | null = searchId;
  const saved = id === null ? null : await waitForClosedSearch(() => load(id), wait);
  if (saved) return { saved, view: finalViewOf(saved) };
  if (signal.aborted) return { saved, view: { status: "cancelled", summary: null, failure: null } };
  return { saved, view: { status: "failed", summary: null, failure } };
}
