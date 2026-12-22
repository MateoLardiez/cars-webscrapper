import { EventEmitter } from "node:events";
import type { Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CANCELLED_REASON, type SearchFilters } from "@cars-webscrapper/shared";
import type { Extractor } from "../src/services/search/extractorClient.js";

const mocks = vi.hoisted(() => ({
  searches: {
    create: vi.fn(),
    findById: vi.fn(),
    markDone: vi.fn(),
    markFailed: vi.fn(),
    markCancelled: vi.fn(),
    saveSiteResults: vi.fn(),
  },
  createCar: vi.fn(),
  extractor: {} as Extractor,
}));

vi.mock("../src/repositories/searchRepository.js", () => ({ searchRepository: mocks.searches }));
vi.mock("../src/repositories/carRepository.js", () => ({ carRepository: { create: mocks.createCar } }));
vi.mock("../src/services/search/extractorClient.js", () => ({
  carsCli: () => async () => "",
  createExtractor: () => mocks.extractor,
}));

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

// The parts of an Express response that a search uses
class FakeResponse extends EventEmitter {
  writableEnded = false;
  setHeader() {}
  flushHeaders() {}
  write(_chunk: string) {
    return true;
  }
  end() {
    this.writableEnded = true;
    this.emit("close");
  }
}

type SearchService = typeof import("../src/services/searchService.js");

// The service keeps a shutdown flag for the whole process, so each test loads a fresh copy
let service: SearchService;

describe("cancelRunningSearches", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.resetModules();
    service = await import("../src/services/searchService.js");
    mocks.searches.create.mockResolvedValue({ id: 7 });
    mocks.searches.markDone.mockResolvedValue({ id: 7, carsFound: 0 });
    mocks.extractor = {
      sites: async () => ({ sites: [{ id: "alpha", start_url: "start", currency: "USD" }] }),
      list: async () => ({ supported: true, url_used: "start", listings: [], next_page_url: null }),
      details: async () => ({ supported: true, results: [] }),
    };
  });

  it("stores a running search as cancelled", async () => {
    const res = new FakeResponse();
    mocks.extractor.list = async () => {
      void service.cancelRunningSearches();
      throw new Error("The operation was aborted");
    };

    await service.runSearch(filters, res as unknown as Response);

    expect(mocks.searches.markCancelled).toHaveBeenCalledWith(7, CANCELLED_REASON, expect.any(Number), expect.anything());
    expect(mocks.searches.markFailed).not.toHaveBeenCalled();
    expect(res.writableEnded).toBe(true);
  });

  it("resolves only after the cancelled search has stored its status", async () => {
    let stored = false;
    mocks.searches.markCancelled.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      stored = true;
    });
    // Holds the search inside its first site listing until the test releases it
    let reachedListing!: () => void;
    const listing = new Promise<void>((resolve) => (reachedListing = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mocks.extractor.list = async () => {
      reachedListing();
      await gate;
      throw new Error("The operation was aborted");
    };

    const search = service.runSearch(filters, new FakeResponse() as unknown as Response);
    await listing;
    const shutdown = service.cancelRunningSearches();
    release();
    await shutdown;

    expect(stored).toBe(true);
    await search;
  });

  it("cancels a search that starts after the shutdown began", async () => {
    await service.cancelRunningSearches();
    const list = vi.spyOn(mocks.extractor, "list");

    await service.runSearch(filters, new FakeResponse() as unknown as Response);

    expect(list).not.toHaveBeenCalled();
    expect(mocks.searches.markCancelled).toHaveBeenCalledTimes(1);
    expect(mocks.searches.markDone).not.toHaveBeenCalled();
  });
});
