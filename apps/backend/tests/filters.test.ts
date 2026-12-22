import { describe, expect, it } from "vitest";
import {
  canonicalTransmission,
  isCandidate,
  matchesFilters,
  onlyLacksData,
  type ListingFacts,
  type SearchFilters,
} from "../src/services/search/filters.js";

const noFilters: SearchFilters = {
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

// The example request: under USD 10.000, under 100.000 km, manual, not yellow or green
const exampleFilters: SearchFilters = {
  ...noFilters,
  maxPriceUsd: 10000,
  maxKm: 100000,
  transmission: "manual",
  excludeColors: ["amarillo", "verde"],
};

const goodCar: ListingFacts = {
  brand: "Ford",
  model: "Ka",
  year: 2018,
  km: 75000,
  priceUsd: 9500,
  transmission: "Manual",
  color: "plata",
};

describe("onlyLacksData", () => {
  it("is true when a filtered field is unknown and the rest pass", () => {
    expect(onlyLacksData({ ...goodCar, transmission: null }, exampleFilters)).toBe(true);
  });

  it("is false when another filter fails", () => {
    expect(onlyLacksData({ ...goodCar, transmission: null, km: 100001 }, exampleFilters)).toBe(false);
  });

  it("is false for a match and for an unknown field nobody filters on", () => {
    expect(onlyLacksData(goodCar, exampleFilters)).toBe(false);
    expect(onlyLacksData({ ...goodCar, year: null }, exampleFilters)).toBe(false);
  });
});

describe("matchesFilters", () => {
  it("accepts a listing that meets every filter", () => {
    expect(matchesFilters(goodCar, exampleFilters)).toBe(true);
  });

  it("accepts anything when there are no filters", () => {
    const unknown = { brand: null, model: null, year: null, km: null, priceUsd: null, transmission: null, color: null };
    expect(matchesFilters(unknown, noFilters)).toBe(true);
  });

  it.each([
    ["price above the max", { priceUsd: 10001 }],
    ["km above the max", { km: 100001 }],
    ["automatic transmission", { transmission: "Automática" }],
    ["excluded color", { color: "verde" }],
  ])("rejects %s", (_label, change) => {
    expect(matchesFilters({ ...goodCar, ...change }, exampleFilters)).toBe(false);
  });

  it("keeps limits inclusive", () => {
    expect(matchesFilters({ ...goodCar, priceUsd: 10000, km: 100000 }, exampleFilters)).toBe(true);
  });

  it("rejects a listing whose filtered field is unknown", () => {
    expect(matchesFilters({ ...goodCar, priceUsd: null }, exampleFilters)).toBe(false);
  });

  it.each([null, ""])("keeps a listing with unknown color %j, with include and exclude lists", (color) => {
    const car = { ...goodCar, color };
    expect(matchesFilters(car, { ...noFilters, includeColors: ["rojo"] })).toBe(true);
    expect(matchesFilters(car, { ...noFilters, excludeColors: ["rojo"] })).toBe(true);
    expect(matchesFilters(car, exampleFilters)).toBe(true);
  });

  it("still applies the other filters to a listing with unknown color", () => {
    expect(matchesFilters({ ...goodCar, color: null, km: 100001 }, exampleFilters)).toBe(false);
    expect(matchesFilters({ ...goodCar, color: null, transmission: null }, exampleFilters)).toBe(false);
  });

  it("applies year ranges", () => {
    const filters = { ...noFilters, minYear: 2015, maxYear: 2018 };
    expect(matchesFilters({ ...goodCar, year: 2014 }, filters)).toBe(false);
    expect(matchesFilters({ ...goodCar, year: 2016 }, filters)).toBe(true);
  });

  it("matches colors ignoring case and accents, and honors include lists", () => {
    const filters = { ...noFilters, includeColors: ["gris", "Marron"] };
    expect(matchesFilters({ ...goodCar, color: "gris" }, filters)).toBe(true);
    expect(matchesFilters({ ...goodCar, color: "marrón" }, filters)).toBe(true);
    expect(matchesFilters({ ...goodCar, color: "rojo" }, filters)).toBe(false);
  });

  it("compares whole colors, not substrings", () => {
    const include = { ...noFilters, includeColors: ["gris"] };
    expect(matchesFilters({ ...goodCar, color: "Grisáceo" }, include)).toBe(false);
    // "gris plata" is silver, not grey
    expect(matchesFilters({ ...goodCar, color: "gris plata" }, include)).toBe(false);
    expect(matchesFilters({ ...goodCar, color: "gris plata" }, { ...noFilters, includeColors: ["plata"] })).toBe(true);
  });

  it("treats an off-palette color as known: it passes an exclude and fails an include", () => {
    const car = { ...goodCar, color: "Dorado" };
    expect(matchesFilters(car, { ...noFilters, excludeColors: ["verde"] })).toBe(true);
    expect(matchesFilters(car, { ...noFilters, includeColors: ["verde"] })).toBe(false);
  });

  it("does not match off-palette cars by an off-palette name asked for", () => {
    const car = { ...goodCar, color: "Dorado" };
    expect(matchesFilters(car, { ...noFilters, includeColors: ["violeta"] })).toBe(false);
    expect(matchesFilters(car, { ...noFilters, excludeColors: ["violeta"] })).toBe(true);
  });

  it("looks at every color of a two-tone car", () => {
    const car = { ...goodCar, color: "Blanco, Negro" };
    expect(matchesFilters(car, { ...noFilters, excludeColors: ["negro"] })).toBe(false);
    expect(matchesFilters(car, { ...noFilters, includeColors: ["negro"] })).toBe(true);
    expect(matchesFilters(car, { ...noFilters, includeColors: ["rojo"] })).toBe(false);
  });

  it("maps synonyms in the filter lists to their palette color", () => {
    const include = { ...noFilters, includeColors: ["plateado"] };
    expect(matchesFilters({ ...goodCar, color: "plata" }, include)).toBe(true);
    const exclude = { ...noFilters, excludeColors: ["silver"] };
    expect(matchesFilters({ ...goodCar, color: "plata" }, exclude)).toBe(false);
  });

  it.each([
    ["Manual", "manual", true],
    ["Mecánica", "manual", true],
    ["Automática", "automatic", true],
    ["CVT", "automatic", true],
    ["Manual", "automatic", false],
  ] as const)("transmission %s for %s is %s", (value, wanted, expected) => {
    const filters = { ...noFilters, transmission: wanted };
    expect(matchesFilters({ ...goodCar, transmission: value }, filters)).toBe(expected);
  });

  it.each([
    ["Automatico", "automatic"],
    ["Automático", "automatic"],
    ["Automática", "automatic"],
    ["Automática secuencial", "automatic"],
    ["CVT", "automatic"],
    ["Manual", "manual"],
    ["Mecánica", "manual"],
    ["Pedales", null],
    ["", null],
    [null, null],
  ] as const)("canonicalTransmission(%s) is %s", (value, expected) => {
    expect(canonicalTransmission(value)).toBe(expected);
  });
});

describe("brand and model", () => {
  const fordKa = { ...noFilters, brand: "Ford", model: "Ka" };

  it("accepts the wanted brand and model, ignoring case and accents", () => {
    expect(matchesFilters(goodCar, fordKa)).toBe(true);
    expect(matchesFilters({ ...goodCar, brand: "FORD", model: "ka" }, fordKa)).toBe(true);
    expect(matchesFilters({ ...goodCar, brand: "Citroen" }, { ...noFilters, brand: "Citroën" })).toBe(true);
  });

  it("rejects another brand or another model", () => {
    expect(matchesFilters({ ...goodCar, brand: "Fiat" }, fordKa)).toBe(false);
    expect(matchesFilters({ ...goodCar, model: "Focus" }, fordKa)).toBe(false);
  });

  it("filters by brand alone", () => {
    const fordOnly = { ...noFilters, brand: "Ford" };
    expect(matchesFilters({ ...goodCar, model: "Focus" }, fordOnly)).toBe(true);
    expect(matchesFilters({ ...goodCar, brand: "Fiat" }, fordOnly)).toBe(false);
  });

  it("rejects a listing whose brand or model is unknown", () => {
    expect(matchesFilters({ ...goodCar, brand: null }, fordKa)).toBe(false);
    expect(matchesFilters({ ...goodCar, model: null }, fordKa)).toBe(false);
  });

  it("does not look at the model when none is wanted", () => {
    expect(matchesFilters({ ...goodCar, model: null }, { ...noFilters, brand: "Ford" })).toBe(true);
  });

  it("keeps a card with unknown brand or model, but drops a card that fails", () => {
    expect(isCandidate({ ...goodCar, brand: null, model: null }, fordKa)).toBe(true);
    expect(isCandidate({ ...goodCar, brand: "Fiat" }, fordKa)).toBe(false);
    expect(isCandidate({ ...goodCar, model: "Focus" }, fordKa)).toBe(false);
  });
});

describe("isCandidate", () => {
  it("keeps a card with missing fields, to check them in the details", () => {
    const card = { brand: null, model: null, year: null, km: null, priceUsd: null, transmission: null, color: null };
    expect(isCandidate(card, exampleFilters)).toBe(true);
  });

  it("drops a card when a known field fails", () => {
    expect(isCandidate({ ...goodCar, km: 150000, color: null }, exampleFilters)).toBe(false);
  });
});
