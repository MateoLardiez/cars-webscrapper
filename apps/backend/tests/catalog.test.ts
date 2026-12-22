import { describe, expect, it } from "vitest";
import { canonicalBrand, canonicalModel, getCatalog } from "../src/services/search/catalog.js";

describe("catalog", () => {
  it("lists brands with their models", () => {
    const catalog = getCatalog();
    const volkswagen = catalog.brands.find((brand) => brand.name === "Volkswagen");
    expect(volkswagen?.models.map((model) => model.name)).toContain("Gol");
  });

  it.each([
    ["Volkswagen", "Volkswagen"],
    ["VW", "Volkswagen"],
    ["  vw ", "Volkswagen"],
    ["citroen", "Citroën"],
    ["Mercedes Benz", "Mercedes-Benz"],
    ["DS Automobiles", "DS"],
  ])("resolves brand %s to %s", (raw, expected) => {
    expect(canonicalBrand(raw)).toBe(expected);
  });

  it("returns null for a brand outside the catalog", () => {
    expect(canonicalBrand("Lada")).toBeNull();
    expect(canonicalBrand("")).toBeNull();
  });

  it("resolves a model under its brand, including variants of it", () => {
    expect(canonicalModel("Volkswagen", "gol")).toBe("Gol");
    expect(canonicalModel("Volkswagen", "Gol Trend")).toBe("Gol");
    expect(canonicalModel("Ford", "ecosport")).toBe("EcoSport");
  });

  it("does not take another model that merely starts the same way", () => {
    expect(canonicalModel("Volkswagen", "Gold")).toBeNull();
  });

  it.each([
    ["Renault", "Clio", "Clio"],
    ["Nissan", "March", "March"],
    ["Peugeot", "308", "308"],
    ["Citroën", "C3 Aircross", "C3 Aircross"],
    ["Renault", "Stepway", "Sandero"],
  ])("resolves %s %s to %s", (brand, raw, expected) => {
    expect(canonicalModel(brand, raw)).toBe(expected);
  });

  it.each([
    ["Mercedes-Benz", "C250", "C"],
    ["Mercedes-Benz", "C 250", "C"],
    ["Mercedes-Benz", "A200", "A"],
    ["Mercedes-Benz", "C63", "C"],
    ["Mercedes-Benz", "GLC300", "GLC"],
    ["BMW", "118i", "Serie 1"],
    ["BMW", "120", "Serie 1"],
  ])("resolves the version %s %s to %s", (brand, raw, expected) => {
    expect(canonicalModel(brand, raw)).toBe(expected);
  });

  it("does not take a longer number as a version", () => {
    expect(canonicalModel("Mercedes-Benz", "C2500")).toBeNull();
    expect(canonicalModel("BMW", "1200")).toBeNull();
  });

  it("resolves every name and alias of the catalog to its model", () => {
    for (const brand of getCatalog().brands) {
      for (const model of brand.models) {
        for (const name of [model.name, ...model.aliases]) {
          expect(canonicalModel(brand.name, name)).toBe(model.name);
        }
      }
    }
  });

  it("returns null for a model the brand does not have", () => {
    expect(canonicalModel("Fiat", "Ka")).toBeNull();
    expect(canonicalModel("Lada", "Niva")).toBeNull();
  });
});
