import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchFilters, SseEvent } from "@cars-webscrapper/shared";
import { getSearch, listSearches, streamSearch } from "./api.js";
import { HttpError } from "./loadError.js";

function respondWith(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
}

// A response whose body sends each chunk as one piece, like the SSE stream does
function respondWithStream(chunks: string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
}

const filters: SearchFilters = {
  minPriceUsd: null,
  maxPriceUsd: null,
  minKm: null,
  maxKm: null,
  minYear: null,
  maxYear: null,
  transmission: null,
  includeColors: [],
  excludeColors: [],
  brand: null,
  model: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getSearch", () => {
  it("rejects with the status instead of returning the error body", async () => {
    respondWith(404, { error: "Not found" });

    await expect(getSearch(999)).rejects.toEqual(new HttpError(404));
  });
});

describe("listSearches", () => {
  it("rejects with the status instead of returning the error body", async () => {
    respondWith(500, { error: "boom" });

    await expect(listSearches()).rejects.toEqual(new HttpError(500));
  });

  it("returns the page of a successful response", async () => {
    respondWith(200, { searches: [], nextCursor: null });

    await expect(listSearches()).resolves.toEqual({ searches: [], nextCursor: null });
  });

  it("asks for the first page without a cursor", async () => {
    respondWith(200, { searches: [], nextCursor: null });

    await listSearches();

    expect(fetch).toHaveBeenCalledWith("/searches");
  });

  it("sends the cursor to get the next page", async () => {
    respondWith(200, { searches: [], nextCursor: null });

    await listSearches(42);

    expect(fetch).toHaveBeenCalledWith("/searches?cursor=42");
  });
});

describe("streamSearch", () => {
  const done: SseEvent = { type: "done", carsFound: 2, durationMs: 10, usage: null };

  it("skips a malformed event with a warning and keeps reading the next ones", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respondWithStream(["data: {not json\n\n", `data: ${JSON.stringify(done)}\n\n`]);
    const onEvent = vi.fn();

    await streamSearch(filters, onEvent);

    expect(onEvent).toHaveBeenCalledExactlyOnceWith(done);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not hide an error thrown by onEvent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respondWithStream([`data: ${JSON.stringify(done)}\n\n`]);
    const onEvent = vi.fn(() => {
      throw new Error("boom");
    });

    await expect(streamSearch(filters, onEvent)).rejects.toThrow("boom");
    expect(warn).not.toHaveBeenCalled();
  });
});
