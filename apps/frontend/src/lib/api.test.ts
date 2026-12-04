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

  it("returns the searches of a successful response", async () => {
    respondWith(200, []);

    await expect(listSearches()).resolves.toEqual([]);
  });
});
