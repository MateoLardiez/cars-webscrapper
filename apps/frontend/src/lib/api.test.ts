import { afterEach, describe, expect, it, vi } from "vitest";
import { getSearch, listSearches } from "./api.js";
import { HttpError } from "./loadError.js";

function respondWith(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
}

afterEach(() => {
  vi.unstubAllGlobals();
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
