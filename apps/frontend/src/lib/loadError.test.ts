import { describe, expect, it } from "vitest";
import { HttpError, isMissingSearch } from "./loadError.js";

describe("isMissingSearch", () => {
  it("is true for a search that does not exist", () => {
    expect(isMissingSearch(new HttpError(404))).toBe(true);
  });

  it("is true for an id the backend rejects as invalid", () => {
    expect(isMissingSearch(new HttpError(400))).toBe(true);
  });

  it("is false when the server fails", () => {
    expect(isMissingSearch(new HttpError(500))).toBe(false);
    expect(isMissingSearch(new HttpError(502))).toBe(false);
  });

  it("is false when the request never gets an answer", () => {
    expect(isMissingSearch(new TypeError("Failed to fetch"))).toBe(false);
  });
});
