import { describe, expect, it, vi } from "vitest";
import { CANCELLED_REASON } from "@cars-webscrapper/shared";
import { finalViewOf, waitForClosedSearch, type SavedSearch } from "./reconcileSearch.js";

function saved(overrides: Partial<SavedSearch>): SavedSearch {
  return {
    id: 7,
    createdAt: "2026-01-01T00:00:00.000Z",
    query: "any",
    sourceUrl: "",
    status: "done",
    failureReason: null,
    durationMs: 1500,
    carsFound: 3,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    filters: null,
    sites: [],
    cars: [],
    ...overrides,
  };
}

const noWait = { attempts: 3, delayMs: 0 };

describe("waitForClosedSearch", () => {
  it("reads again while the backend is still closing the search", async () => {
    const done = saved({ status: "done" });
    const load = vi.fn().mockResolvedValueOnce(saved({ status: "running" })).mockResolvedValue(done);

    expect(await waitForClosedSearch(load, noWait)).toBe(done);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("retries a request that fails or answers with an error body", async () => {
    const done = saved({ status: "done" });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ error: "Not found" })
      .mockResolvedValue(done);

    expect(await waitForClosedSearch(load, noWait)).toBe(done);
  });

  it("gives up on a search that never closes", async () => {
    const load = vi.fn().mockResolvedValue(saved({ status: "running" }));

    expect(await waitForClosedSearch(load, noWait)).toBeNull();
    expect(load).toHaveBeenCalledTimes(3);
  });
});

describe("finalViewOf", () => {
  it("shows as done a search that finished before the backend noticed the cancel", () => {
    expect(finalViewOf(saved({ status: "done" }))).toEqual({
      status: "done",
      summary: { carsFound: 3, durationMs: 1500 },
      failure: null,
    });
  });

  it("keeps a search saved as cancelled as cancelled", () => {
    expect(finalViewOf(saved({ status: "failed", failureReason: CANCELLED_REASON }))).toEqual({
      status: "cancelled",
      summary: null,
      failure: null,
    });
  });

  it("shows the reason of a search that failed on its own", () => {
    expect(finalViewOf(saved({ status: "failed", failureReason: "alpha: boom" }))).toEqual({
      status: "failed",
      summary: null,
      failure: "alpha: boom",
    });
  });
});
