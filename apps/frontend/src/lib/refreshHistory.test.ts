import { describe, expect, it, vi } from "vitest";
import type { Search, SearchPage } from "@cars-webscrapper/shared";
import { fetchRunning, mergeRefreshed } from "./refreshHistory.js";

function search(id: number, overrides: Partial<Search> = {}): Search {
  return {
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    query: `search ${id}`,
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
    ...overrides,
  };
}

describe("mergeRefreshed", () => {
  it("updates the refreshed rows and keeps every loaded page in order", () => {
    const loaded = [search(3, { status: "running" }), search(2), search(1)];
    const closed = search(3, { carsFound: 8 });

    expect(mergeRefreshed(loaded, [closed])).toEqual([closed, loaded[1], loaded[2]]);
  });

  it("does not add searches that were not loaded", () => {
    const loaded = [search(2), search(1)];

    expect(mergeRefreshed(loaded, [search(3), search(2)]).map((s) => s.id)).toEqual([2, 1]);
  });
});

describe("fetchRunning", () => {
  // Pages of two searches, newest first, starting below the cursor
  const loader = (all: Search[]) =>
    vi.fn(async (cursor: number): Promise<SearchPage> => {
      const searches = all.filter((s) => s.id < cursor).slice(0, 2);
      return { searches, nextCursor: null };
    });

  it("requests nothing when no loaded search is running", async () => {
    const load = loader([]);

    expect(await fetchRunning([search(2), search(1)], load)).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it("reads one page when it holds every running search", async () => {
    const all = [search(3, { status: "running" }), search(2, { status: "running" }), search(1)];
    const load = loader(all);

    expect((await fetchRunning(all, load)).map((s) => s.id)).toEqual([3, 2]);
    expect(load.mock.calls).toEqual([[4]]);
  });

  it("also reads the page of a running search older than the first one", async () => {
    const all = [search(9, { status: "running" }), search(8), search(7), search(1, { status: "running" })];
    const load = loader(all);

    expect((await fetchRunning(all, load)).map((s) => s.id)).toEqual([9, 8, 1]);
    expect(load.mock.calls).toEqual([[10], [2]]);
  });
});
