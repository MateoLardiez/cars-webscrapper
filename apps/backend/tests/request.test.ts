import { describe, expect, it } from "vitest";
import { parseListQuery, parseSearchId, parseSearchRequest } from "../src/services/search/request.js";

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

describe("parseListQuery", () => {
  it("defaults to 50 results from the newest", () => {
    expect(parseListQuery({})).toEqual({ ok: true, limit: 50, cursor: null });
  });

  it("accepts a limit up to 200 and a cursor", () => {
    expect(parseListQuery({ limit: "200", cursor: "7" })).toEqual({ ok: true, limit: 200, cursor: 7 });
  });

  it.each([
    ["a limit of zero", { limit: "0" }],
    ["a limit above 200", { limit: "201" }],
    ["a text limit", { limit: "abc" }],
    ["a repeated limit", { limit: ["1", "2"] }],
    ["a negative cursor", { cursor: "-1" }],
    ["a decimal cursor", { cursor: "1.5" }],
    ["an empty cursor", { cursor: "" }],
    ["a repeated cursor", { cursor: ["1", "2"] }],
  ])("rejects %s", (_label, query) => {
    expect(parseListQuery(query).ok).toBe(false);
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
    ["a decimal year", { minYear: 2015.5 }],
    ["a decimal km", { maxKm: 100000.5 }],
    ["a price of 1e300", { minPriceUsd: 1e300 }],
    ["a km of 1e300", { minKm: 1e300 }],
    ["a km above the cap", { maxKm: 10_000_001 }],
    ["a price above the cap", { maxPriceUsd: 100_000_001 }],
  ])("rejects %s", (_label, body) => {
    const result = parseSearchRequest(body);
    expect(result.ok).toBe(false);
  });

  it("names the color that is outside the palette", () => {
    expect(parseSearchRequest({ excludeColors: ["dorado"] })).toEqual({
      ok: false,
      error: "Color desconocido: dorado",
    });
  });

  it("describes an invalid field in Spanish", () => {
    expect(parseSearchRequest({ maxKm: "100000" })).toEqual({
      ok: false,
      error: expect.stringMatching(/^Filtros inválidos: maxKm Entrada inválida/),
    });
  });

  it("turns color synonyms into palette names", () => {
    expect(parseSearchRequest({ includeColors: ["plateado"], excludeColors: ["negro"] })).toMatchObject({
      ok: true,
      filters: { includeColors: ["plata"], excludeColors: ["negro"] },
    });
  });

  it("names the field in the messages for decimals and caps", () => {
    expect(parseSearchRequest({ minYear: 2015.5 })).toEqual({ ok: false, error: "Año: debe ser un número entero" });
    expect(parseSearchRequest({ minKm: 1e300 })).toEqual({
      ok: false,
      error: "Kilometraje: no puede ser mayor que 10.000.000",
    });
    expect(parseSearchRequest({ maxPriceUsd: 100_000_001 })).toEqual({
      ok: false,
      error: "Precio: no puede ser mayor que 100.000.000",
    });
  });

  it("stores a repeated color once", () => {
    expect(parseSearchRequest({ includeColors: ["rojo", "roja", "rojo"] })).toMatchObject({
      ok: true,
      filters: { includeColors: ["rojo"] },
    });
  });

  it("rejects a color that is both included and excluded, and names it", () => {
    expect(parseSearchRequest({ includeColors: ["rojo"], excludeColors: ["rojo"] })).toEqual({
      ok: false,
      error: "Colores incluidos y excluidos a la vez: rojo",
    });
    expect(parseSearchRequest({ includeColors: ["plateado"], excludeColors: ["silver"] })).toEqual({
      ok: false,
      error: "Colores incluidos y excluidos a la vez: plata",
    });
  });

  it("accepts a decimal price", () => {
    expect(parseSearchRequest({ maxPriceUsd: 12345.5 })).toMatchObject({
      ok: true,
      filters: { maxPriceUsd: 12345.5 },
    });
  });

  it("accepts the first and last years allowed", () => {
    const lastYear = new Date().getFullYear() + 1;
    expect(parseSearchRequest({ minYear: 1900, maxYear: lastYear })).toMatchObject({
      ok: true,
      filters: { minYear: 1900, maxYear: lastYear },
    });
  });

  it("rejects keys that are not filters and names them", () => {
    expect(parseSearchRequest({ filters: "nope" })).toEqual({ ok: false, error: "Filtros desconocidos: filters" });
    expect(parseSearchRequest({ maxPrice: 5000, maxKm: 1000, color: "rojo" })).toEqual({
      ok: false,
      error: "Filtros desconocidos: maxPrice, color",
    });
  });

  it("rejects a body that is not an object", () => {
    expect(parseSearchRequest(null).ok).toBe(false);
    expect(parseSearchRequest("ford").ok).toBe(false);
  });
});
