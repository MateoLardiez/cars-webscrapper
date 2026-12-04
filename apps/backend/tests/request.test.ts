import { describe, expect, it } from "vitest";
import { parseSearchId, parseSearchRequest } from "../src/services/search/request.js";

describe("parseSearchId", () => {
  it("accepts a positive integer", () => {
    expect(parseSearchId("12")).toBe(12);
  });

  it.each([
    ["text", "abc"],
    ["a negative number", "-1"],
    ["a decimal", "1.5"],
    ["zero", "0"],
    ["an empty string", ""],
    ["a number too big to be exact", "99999999999999999999"],
  ])("rejects %s", (_label, raw) => {
    expect(parseSearchId(raw)).toBeNull();
  });
});

describe("parseSearchRequest", () => {
  it("fills every missing filter with null or an empty list", () => {
    expect(parseSearchRequest({})).toEqual({
      ok: true,
      filters: {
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
      },
    });
  });

  it("keeps the filters of the form", () => {
    const result = parseSearchRequest({
      maxPriceUsd: 10000,
      maxKm: 100000,
      transmission: "manual",
      excludeColors: ["amarillo", "verde"],
    });
    expect(result).toMatchObject({
      ok: true,
      filters: { maxPriceUsd: 10000, maxKm: 100000, transmission: "manual", excludeColors: ["amarillo", "verde"] },
    });
  });

  it("turns brand and model into their canonical names", () => {
    const result = parseSearchRequest({ brand: "vw", model: "gol trend" });
    expect(result).toMatchObject({ ok: true, filters: { brand: "Volkswagen", model: "Gol" } });
  });

  it.each([
    ["an unknown brand", { brand: "Lada" }],
    ["a model without brand", { model: "Ka" }],
    ["a model of another brand", { brand: "Fiat", model: "Ka" }],
    ["a min above the max", { minKm: 5000, maxKm: 1000 }],
    ["a negative number", { maxKm: -1 }],
    ["a number sent as text", { maxKm: "100000" }],
    ["an unknown transmission", { transmission: "semi" }],
    ["a color outside the palette to include", { includeColors: ["violeta"] }],
    ["a color outside the palette to exclude", { excludeColors: ["dorado"] }],
    ["a year before 1900", { minYear: 1800 }],
    ["a year after next year", { maxYear: new Date().getFullYear() + 2 }],
  ])("rejects %s", (_label, body) => {
    const result = parseSearchRequest(body);
    expect(result.ok).toBe(false);
  });

  it("names the color that is outside the palette", () => {
    expect(parseSearchRequest({ excludeColors: ["dorado"] })).toEqual({
      ok: false,
      error: "Unknown color: dorado",
    });
  });

  it("turns color synonyms into palette names", () => {
    expect(parseSearchRequest({ includeColors: ["plateado"], excludeColors: ["silver"] })).toMatchObject({
      ok: true,
      filters: { includeColors: ["plata"], excludeColors: ["plata"] },
    });
  });

  it("accepts the first and last years allowed", () => {
    const lastYear = new Date().getFullYear() + 1;
    expect(parseSearchRequest({ minYear: 1900, maxYear: lastYear })).toMatchObject({
      ok: true,
      filters: { minYear: 1900, maxYear: lastYear },
    });
  });

  it("rejects a body that is not an object", () => {
    expect(parseSearchRequest(null).ok).toBe(false);
    expect(parseSearchRequest("ford").ok).toBe(false);
  });
});
