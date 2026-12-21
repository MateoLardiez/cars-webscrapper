import { describe, expect, it } from "vitest";
import type { SearchFilters } from "@cars-webscrapper/shared";
import { colorText, filtersByColor, showsColorColumn } from "./colorColumn.js";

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

describe("filtersByColor", () => {
  it("is true with an include or an exclude list", () => {
    expect(filtersByColor({ ...noFilters, includeColors: ["rojo"] })).toBe(true);
    expect(filtersByColor({ ...noFilters, excludeColors: ["rojo"] })).toBe(true);
  });

  it("is false without color lists or without stored filters", () => {
    expect(filtersByColor(noFilters)).toBe(false);
    expect(filtersByColor(null)).toBe(false);
  });
});

describe("showsColorColumn", () => {
  it("shows the column in a color search even if no car has a color", () => {
    expect(showsColorColumn([{ color: null }], true)).toBe(true);
  });

  it("shows it without a color filter only when some car has a color", () => {
    expect(showsColorColumn([{ color: null }], false)).toBe(false);
    expect(showsColorColumn([{ color: null }, { color: "gris" }], false)).toBe(true);
  });
});

describe("colorText", () => {
  it("shows the color of the car", () => {
    expect(colorText("gris", true)).toBe("gris");
    expect(colorText("gris", false)).toBe("gris");
  });

  it("warns about an unknown color only in a color search", () => {
    expect(colorText(null, true)).toBe("Color sin verificar");
    expect(colorText(null, false)).toBe("—");
  });
});
