import type { Response } from "express";
import { CANCELLED_REASON, type SearchFilters, type UsageSummary } from "@cars-webscrapper/shared";
import { searchRepository } from "../repositories/searchRepository.js";
import { carRepository } from "../repositories/carRepository.js";
import { initSse, sendSseEvent } from "../lib/sse.js";
import { carsCli, createExtractor } from "./search/extractorClient.js";
import { createUsdConverter } from "./search/currency.js";
import { failureReason } from "./search/failureReason.js";
import { describeFilters } from "./search/describe.js";
import { searchSites, summarizeOutcomes, type SiteOutcome } from "./search/searchSites.js";
import { toSearchDetail } from "./search/searchDetail.js";

// Searches read the sites with code only: no LLM call, so no tokens and no cost
const NO_USAGE: UsageSummary = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
};

// A search only lives inside the process that runs it: at startup, any search
// still marked as running was cut off and nothing will ever close it
export async function failInterruptedSearches() {
  return searchRepository.markInterrupted("Interrumpida por un reinicio del servidor");
}

// Every search running in this process, with the promise that settles once its
// response has ended. A shutdown aborts them and waits for those promises
const activeSearches = new Map<AbortController, Promise<void>>();
// Set by a shutdown: a search that starts after it is cancelled before reading any site
let cancelling = false;

// Aborting makes each search stop like a client disconnect: it is stored as cancelled
// and its response ends. Resolves once every search has stored its final status
export async function cancelRunningSearches() {
  cancelling = true;
  for (const abort of activeSearches.keys()) abort.abort();
  await Promise.allSettled(activeSearches.values());
}

// Null when there is no such search
export async function getSearchDetail(id: number) {
  const search = await searchRepository.findById(id);
  return search ? toSearchDetail(search) : null;
}

// The per-site rows are secondary: failing to write them must not change how the search ends
async function saveSiteResults(searchId: number, outcomes: SiteOutcome[]) {
  try {
    await searchRepository.saveSiteResults(searchId, outcomes);
  } catch (err) {
    console.error(`Could not save the site results of search ${searchId}`, err);
  }
}

// The client still has to get its final event. A search that cannot be closed stays
// as running until the next startup fails it
async function closeSearch(searchId: number, close: () => Promise<unknown>) {
  try {
    await close();
  } catch (err) {
    console.error(`Could not close search ${searchId}`, err);
  }
}

// Null when it cannot be stored. No source URL: the search runs on every site with an adapter
async function createSearch(filters: SearchFilters) {
  try {
    return await searchRepository.create(describeFilters(filters), "", JSON.stringify(filters));
  } catch (err) {
    console.error("Could not create the search", err);
    return null;
  }
}

export async function runSearch(filters: SearchFilters, res: Response) {
  const abort = new AbortController();
  if (cancelling) abort.abort();
  // Registered before the first `await` of searchFlow, so no shutdown can miss it
  const finished = searchFlow(filters, res, abort);
  activeSearches.set(abort, finished);
  return finished;
}

async function searchFlow(filters: SearchFilters, res: Response, abort: AbortController) {
  // The client closing the stream cancels the search. Listen before the first
  // `await`: "close" is not emitted again for a late listener.
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  initSse(res);

  const search = await createSearch(filters);
  if (!search) {
    sendSseEvent(res, { type: "extraction_failed", reason: "No se pudo guardar la búsqueda en la base de datos" });
    activeSearches.delete(abort);
    res.end();
    return;
  }
  const startedAt = Date.now();
  sendSseEvent(res, { type: "search_started", searchId: search.id });

  try {
    const converter = createUsdConverter({ signal: abort.signal });
    const outcomes = await searchSites(filters, {
      extractor: createExtractor(carsCli(abort.signal)),
      signal: abort.signal,
      toUsd: converter.toUsd,
      usdRate: converter.usdRate,
      saveCar: async (car) => {
        const saved = await carRepository.create({ ...car, searchId: search.id });
        sendSseEvent(res, { type: "car_saved", car: saved });
      },
      emit: (event) => sendSseEvent(res, event),
    });

    // Saved before the status, so a failed search keeps its per-site results too
    await saveSiteResults(search.id, outcomes);
    const durationMs = Date.now() - startedAt;
    // A disconnect after the last site finished leaves a complete search: not cancelled
    if (outcomes.some((outcome) => outcome.reason === CANCELLED_REASON)) {
      await closeSearch(search.id, () =>
        searchRepository.markCancelled(search.id, CANCELLED_REASON, durationMs, NO_USAGE)
      );
      return;
    }
    const { status, failureReason } = summarizeOutcomes(outcomes);
    if (status === "failed") {
      const reason = failureReason ?? "Error desconocido";
      await closeSearch(search.id, () => searchRepository.markFailed(search.id, reason, durationMs, NO_USAGE));
      sendSseEvent(res, { type: "extraction_failed", reason });
      return;
    }
    const done = await searchRepository.markDone(search.id, durationMs, NO_USAGE, failureReason);
    sendSseEvent(res, { type: "done", carsFound: done.carsFound, durationMs, usage: NO_USAGE });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    // Reading the list of sites throws when the abort kills it
    if (abort.signal.aborted) {
      await closeSearch(search.id, () =>
        searchRepository.markCancelled(search.id, CANCELLED_REASON, durationMs, NO_USAGE)
      );
      return;
    }
    const reason = failureReason(err, `Search ${search.id} failed`);
    await closeSearch(search.id, () => searchRepository.markFailed(search.id, reason, durationMs, NO_USAGE));
    sendSseEvent(res, { type: "extraction_failed", reason });
  } finally {
    activeSearches.delete(abort);
    res.end();
  }
}
