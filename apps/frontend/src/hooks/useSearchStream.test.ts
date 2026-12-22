// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANCELLED_REASON, type Car, type SearchFilters, type SseEvent } from "@cars-webscrapper/shared";
import { getSearch, streamSearch } from "../lib/api.js";
import { CONNECTION_LOST_REASON } from "../lib/followSearch.js";
import type { SavedSearch } from "../lib/reconcileSearch.js";
import { useSearchStream } from "./useSearchStream.js";

vi.mock("../lib/api.js", () => ({ getSearch: vi.fn(), streamSearch: vi.fn() }));

const getSearchMock = vi.mocked(getSearch);
const streamSearchMock = vi.mocked(streamSearch);

const FILTERS: SearchFilters = {
  minPriceUsd: null,
  maxPriceUsd: 20000,
  minKm: null,
  maxKm: null,
  minYear: null,
  maxYear: null,
  transmission: null,
  includeColors: [],
  excludeColors: [],
  brand: "Toyota",
  model: null,
};

const STORED_FAILURE = "kavak: la página no respondió";

// The search as the backend stores it once the user cancels it
function cancelledSearch(cars: Car[]): SavedSearch {
  return {
    id: 7,
    createdAt: "2026-01-01T00:00:00.000Z",
    query: "",
    sourceUrl: "",
    status: "failed",
    failureReason: CANCELLED_REASON,
    durationMs: null,
    carsFound: cars.length,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheCreationTokens: null,
    costUsd: null,
    filters: null,
    sites: [],
    cars,
  };
}

function car(id: number): Car {
  return {
    id,
    searchId: 7,
    name: `Auto ${id}`,
    model: null,
    year: 2020,
    km: 10000,
    priceOriginal: null,
    currencyOriginal: null,
    priceUsd: 15000,
    transmission: null,
    color: null,
    characteristics: null,
    link: "https://example.com/auto",
    site: "kavak",
    savedAt: "2026-01-01T00:00:00.000Z",
  };
}

// A stream the test drives by hand: it emits events, ends, or stops when the search is cancelled
function controlledStream() {
  let onEvent: ((event: SseEvent) => void) | undefined;
  let end: (() => void) | undefined;
  streamSearchMock.mockImplementation(
    (_filters, handler, signal) =>
      new Promise<void>((resolve, reject) => {
        onEvent = handler;
        end = resolve;
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  );
  return {
    emit: (event: SseEvent) => act(() => onEvent?.(event)),
    end: () => act(() => end?.()),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSearchStream", () => {
  it("is running with the filters of the search as soon as it starts", () => {
    controlledStream();
    const { result } = renderHook(() => useSearchStream());

    act(() => {
      void result.current.run(FILTERS);
    });

    expect(result.current.status).toBe("running");
    expect(result.current.filters).toEqual(FILTERS);
    expect(streamSearchMock).toHaveBeenCalledWith(FILTERS, expect.any(Function), expect.any(AbortSignal));
  });

  it("shows the sites, the cars and the summary as the events arrive", async () => {
    const stream = controlledStream();
    const { result } = renderHook(() => useSearchStream());
    act(() => {
      void result.current.run(FILTERS);
    });

    stream.emit({ type: "search_started", searchId: 7 });
    stream.emit({ type: "site_status", site: "kavak", status: "running", carsFound: 0, unreadable: 0, missingData: 0, reason: null });
    stream.emit({ type: "car_saved", car: car(1) });
    stream.emit({ type: "site_status", site: "kavak", status: "done", carsFound: 1, unreadable: 0, missingData: 0, reason: null });
    stream.emit({ type: "done", carsFound: 1, durationMs: 500, usage: null });

    expect(result.current.status).toBe("done");
    expect(result.current.summary).toEqual({ carsFound: 1, durationMs: 500 });
    expect(result.current.cars).toEqual([car(1)]);
    expect(result.current.sites).toMatchObject([{ site: "kavak", status: "done", carsFound: 1 }]);
    // The search_started event is not activity to show
    expect(result.current.feed.entries.map((entry) => entry.event.type)).toEqual([
      "site_status",
      "car_saved",
      "site_status",
      "done",
    ]);
    expect(getSearchMock).not.toHaveBeenCalled();
  });

  it("shows the reason when the extraction fails", async () => {
    const stream = controlledStream();
    const { result } = renderHook(() => useSearchStream());
    act(() => {
      void result.current.run(FILTERS);
    });

    stream.emit({ type: "extraction_failed", reason: "El sitio no respondió" });

    expect(result.current.status).toBe("failed");
    expect(result.current.failure).toBe("El sitio no respondió");
  });

  it("cancels the search and marks the unfinished sites as cancelled", async () => {
    const stream = controlledStream();
    getSearchMock.mockResolvedValue(cancelledSearch([car(1)]));
    const { result } = renderHook(() => useSearchStream());
    act(() => {
      void result.current.run(FILTERS);
    });
    stream.emit({ type: "search_started", searchId: 7 });
    stream.emit({ type: "site_status", site: "kavak", status: "running", carsFound: 0, unreadable: 0, missingData: 0, reason: null });

    act(() => result.current.cancel());

    await waitFor(() => expect(result.current.status).toBe("cancelled"));
    expect(result.current.sites).toMatchObject([{ site: "kavak", status: "failed", reason: CANCELLED_REASON }]);
    expect(getSearchMock).toHaveBeenCalledWith(7);
    expect(result.current.cars).toEqual([car(1)]);
  });

  it("marks the unfinished sites as failed when the connection drops without a final event", async () => {
    const stream = controlledStream();
    // The backend stores the failure as "site: reason", never the frontend's connection text
    getSearchMock.mockResolvedValue({ ...cancelledSearch([]), failureReason: STORED_FAILURE });
    const { result } = renderHook(() => useSearchStream());
    act(() => {
      void result.current.run(FILTERS);
    });
    stream.emit({ type: "search_started", searchId: 7 });
    stream.emit({ type: "site_status", site: "kavak", status: "running", carsFound: 0, unreadable: 0, missingData: 0, reason: null });

    stream.end();

    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.sites).toMatchObject([{ site: "kavak", status: "failed", reason: CONNECTION_LOST_REASON }]);
    expect(result.current.failure).toBe(STORED_FAILURE);
  });

  it("shows the error of a request the server rejected", async () => {
    streamSearchMock.mockRejectedValue(new Error("Los filtros no son válidos"));
    const { result } = renderHook(() => useSearchStream());

    act(() => {
      void result.current.run(FILTERS);
    });

    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.failure).toBe("Los filtros no son válidos");
  });

  it("says the connection was lost when the network fails", async () => {
    streamSearchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useSearchStream());

    act(() => {
      void result.current.run(FILTERS);
    });

    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.failure).toBe(CONNECTION_LOST_REASON);
  });
});

