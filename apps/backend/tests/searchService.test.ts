import { EventEmitter } from "node:events";
import type { Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { CANCELLED_REASON, type SearchFilters, type SseEvent } from "@cars-webscrapper/shared";
import { UNKNOWN_REASON } from "../src/services/search/failureReason.js";
import type { Extractor } from "../src/services/search/extractorClient.js";
import { cancelRunningSearches, runSearch } from "../src/services/searchService.js";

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

const run = (res: FakeResponse) => runSearch(filters, res as unknown as Response);

describe("runSearch", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.searches.create.mockResolvedValue({ id: 7 });
    mocks.searches.markDone.mockResolvedValue({ id: 7, carsFound: 3 });
    mocks.extractor = {
      sites: async () => ({ sites: [{ id: "alpha", start_url: "start", currency: "USD" }] }),
      list: async () => ({ supported: true, url_used: "start", listings: [], next_page_url: null }),
      details: async () => ({ supported: true, results: [] }),
    };
  });

  it("stores the search as cancelled when the client closes the stream", async () => {
    const res = new FakeResponse();
    mocks.extractor.list = async () => {
      res.emit("close");
      throw new Error("The operation was aborted");
    };

    await run(res);

    expect(mocks.searches.markCancelled).toHaveBeenCalledWith(7, CANCELLED_REASON, expect.any(Number), expect.anything());
    expect(mocks.searches.markDone).not.toHaveBeenCalled();
    expect(mocks.searches.markFailed).not.toHaveBeenCalled();
  });

  it("stores it as cancelled when the stream closes while the sites are being listed", async () => {
    const res = new FakeResponse();
    mocks.extractor.sites = async () => {
      res.emit("close");
      throw new Error("The operation was aborted");
    };

    await run(res);

    expect(mocks.searches.markCancelled).toHaveBeenCalledTimes(1);
    expect(mocks.searches.markFailed).not.toHaveBeenCalled();
  });

  it("stores a running search as cancelled when the server shuts down", async () => {
    const res = new FakeResponse();
    mocks.extractor.list = async () => {
      cancelRunningSearches();
      throw new Error("The operation was aborted");
    };

    await run(res);

    expect(mocks.searches.markCancelled).toHaveBeenCalledWith(7, CANCELLED_REASON, expect.any(Number), expect.anything());
    expect(mocks.searches.markFailed).not.toHaveBeenCalled();
    expect(res.writableEnded).toBe(true);
  });

  it("notices a client that leaves while the search is being created", async () => {
    const res = new FakeResponse();
    const list = vi.spyOn(mocks.extractor, "list");
    mocks.searches.create.mockImplementation(async () => {
      res.emit("close");
      return { id: 7 };
    });

    await run(res);

    expect(list).not.toHaveBeenCalled();
    expect(mocks.searches.markCancelled).toHaveBeenCalledTimes(1);
  });

  it("stores the filters when the search is created", async () => {
    await run(new FakeResponse());

    expect(mocks.searches.create).toHaveBeenCalledWith(expect.any(String), "", JSON.stringify(filters));
  });

  it("stores the result of each site", async () => {
    await run(new FakeResponse());

    expect(mocks.searches.saveSiteResults).toHaveBeenCalledWith(7, [
      { site: "alpha", status: "done", carsFound: 0, unreadable: 0, missingData: 0, reason: null },
    ]);
  });

  it("stores the result of each site when the search fails", async () => {
    mocks.extractor.list = async () => {
      throw new Error("boom");
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await run(new FakeResponse());

    expect(mocks.searches.markFailed).toHaveBeenCalledTimes(1);
    expect(mocks.searches.saveSiteResults).toHaveBeenCalledWith(7, [
      expect.objectContaining({ site: "alpha", status: "failed", reason: UNKNOWN_REASON }),
    ]);
    log.mockRestore();
  });

  it("keeps the outcome of the search when the site results cannot be saved", async () => {
    mocks.searches.saveSiteResults.mockRejectedValue(new Error("database is locked"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await run(new FakeResponse());

    expect(mocks.searches.markDone).toHaveBeenCalledTimes(1);
    expect(mocks.searches.markFailed).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("sends the id of the search before reading any site", async () => {
    const res = new FakeResponse();
    const write = vi.spyOn(res, "write");

    await run(res);

    expect(write.mock.calls[0]).toEqual([`data: ${JSON.stringify({ type: "search_started", searchId: 7 })}\n\n`]);
  });

  // The client may already show it as cancelled: it reads this status back to correct itself
  it("stores it as done when the stream closes after the last site finished", async () => {
    const res = new FakeResponse();
    mocks.searches.saveSiteResults.mockImplementation(async () => {
      res.emit("close");
    });

    await run(res);

    expect(mocks.searches.markDone).toHaveBeenCalledTimes(1);
    expect(mocks.searches.markCancelled).not.toHaveBeenCalled();
  });

  it("emits done with the count from markDone without rereading the search", async () => {
    const res = new FakeResponse();
    const write = vi.spyOn(res, "write");

    await run(res);

    expect(mocks.searches.findById).not.toHaveBeenCalled();
    const events = write.mock.calls.map(([chunk]) => chunk);
    expect(events.some((chunk) => chunk.includes('"type":"done"') && chunk.includes('"carsFound":3'))).toBe(true);
  });

  it("stores a search that runs to the end as done", async () => {
    await run(new FakeResponse());

    expect(mocks.searches.markDone).toHaveBeenCalledTimes(1);
    expect(mocks.searches.markCancelled).not.toHaveBeenCalled();
  });

  describe("when the database fails", () => {
    const locked = new Error("database is locked");

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const sentEvents = (write: MockInstance<FakeResponse["write"]>) =>
      write.mock.calls.map(([chunk]) => JSON.parse(String(chunk).replace("data: ", "")) as SseEvent);

    it("tells the client and ends the response when the search cannot be created", async () => {
      mocks.searches.create.mockRejectedValue(locked);
      const res = new FakeResponse();
      const write = vi.spyOn(res, "write");
      const list = vi.spyOn(mocks.extractor, "list");

      await run(res);

      expect(sentEvents(write)).toEqual([{ type: "extraction_failed", reason: expect.any(String) }]);
      expect(res.writableEnded).toBe(true);
      expect(list).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.any(String), locked);
    });

    it("still sends the failure and ends the response when it cannot be stored as failed", async () => {
      mocks.extractor.sites = async () => {
        throw new Error("boom");
      };
      mocks.searches.markFailed.mockRejectedValue(locked);
      const res = new FakeResponse();
      const write = vi.spyOn(res, "write");

      await run(res);

      expect(sentEvents(write).at(-1)).toEqual({ type: "extraction_failed", reason: UNKNOWN_REASON });
      expect(res.writableEnded).toBe(true);
      expect(console.error).toHaveBeenCalledWith(expect.any(String), locked);
    });

    it("keeps the reason of the failed sites when the search cannot be stored as failed", async () => {
      mocks.extractor.list = async () => {
        throw new Error("boom");
      };
      mocks.searches.markFailed.mockRejectedValue(locked);
      const res = new FakeResponse();
      const write = vi.spyOn(res, "write");

      await run(res);

      expect(sentEvents(write).at(-1)).toEqual({ type: "extraction_failed", reason: expect.stringContaining(UNKNOWN_REASON) });
      expect(mocks.searches.markFailed).toHaveBeenCalledTimes(1);
    });

    it("does not retry when a search cancelled while reading a site cannot be stored", async () => {
      const res = new FakeResponse();
      mocks.extractor.list = async () => {
        res.emit("close");
        throw new Error("The operation was aborted");
      };
      mocks.searches.markCancelled.mockRejectedValue(locked);

      await run(res);

      expect(mocks.searches.markCancelled).toHaveBeenCalledTimes(1);
    });

    it("ends the response when neither markDone nor markFailed can be written", async () => {
      mocks.searches.markDone.mockRejectedValue(locked);
      mocks.searches.markFailed.mockRejectedValue(locked);
      const res = new FakeResponse();
      const write = vi.spyOn(res, "write");

      await run(res);

      expect(sentEvents(write).at(-1)).toEqual({ type: "extraction_failed", reason: UNKNOWN_REASON });
      expect(res.writableEnded).toBe(true);
      expect(console.error).toHaveBeenCalledWith(expect.any(String), locked);
    });

    it("ends the response when a cancelled search cannot be stored", async () => {
      const res = new FakeResponse();
      const end = vi.spyOn(res, "end");
      mocks.extractor.sites = async () => {
        res.emit("close");
        throw new Error("The operation was aborted");
      };
      mocks.searches.markCancelled.mockRejectedValue(locked);

      await run(res);

      expect(end).toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.any(String), locked);
    });
  });
});
