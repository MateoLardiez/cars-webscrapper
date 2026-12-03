import { describe, expect, it } from "vitest";
import { EMPTY_FORM, formErrors, formToFilters, hasFormErrors, MIN_YEAR, maxYear } from "./searchForm";

describe("formToFilters", () => {
  it("turns an empty form into filters that accept anything", () => {
    expect(formToFilters(EMPTY_FORM)).toEqual({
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
    });
  });

  it("turns the text of the inputs into numbers", () => {
    const filters = formToFilters({ ...EMPTY_FORM, maxPrice: "10000", maxKm: "100000", minYear: "2015" });
    expect(filters).toMatchObject({ maxPriceUsd: 10000, maxKm: 100000, minYear: 2015, minKm: null });
  });

  it("ignores text that is not a number", () => {
    expect(formToFilters({ ...EMPTY_FORM, maxPrice: "abc" }).maxPriceUsd).toBeNull();
  });

  it("maps the transmission select", () => {
    expect(formToFilters({ ...EMPTY_FORM, transmission: "manual" }).transmission).toBe("manual");
    expect(formToFilters({ ...EMPTY_FORM, transmission: "automatic" }).transmission).toBe("automatic");
    expect(formToFilters({ ...EMPTY_FORM, transmission: "any" }).transmission).toBeNull();
  });

  it("keeps brand, model and colors", () => {
    const filters = formToFilters({
      ...EMPTY_FORM,
      brand: "Ford",
      model: "Ka",
      includeColors: ["gris"],
      excludeColors: ["verde", "amarillo"],
    });
    expect(filters).toMatchObject({ brand: "Ford", model: "Ka", includeColors: ["gris"], excludeColors: ["verde", "amarillo"] });
  });

  it("drops the model when there is no brand", () => {
    expect(formToFilters({ ...EMPTY_FORM, model: "Ka" }).model).toBeNull();
  });
});

describe("formErrors", () => {
  it("accepts an empty form and valid ranges", () => {
    expect(formErrors(EMPTY_FORM)).toEqual({ price: null, km: null, year: null });
    expect(formErrors({ ...EMPTY_FORM, minKm: "1000", maxKm: "1000" }).km).toBeNull();
    expect(hasFormErrors(formErrors(EMPTY_FORM))).toBe(false);
  });

  it.each([
    ["maxPrice", "minPrice", "price", "5000", "1000"],
    ["maxKm", "minKm", "km", "5000", "1000"],
    ["maxYear", "minYear", "year", "2020", "2010"],
  ] as const)("rejects a minimum above the maximum (%s)", (max, min, group, low, high) => {
    expect(formErrors({ ...EMPTY_FORM, [min]: low, [max]: high })[group]).toContain("mínimo es mayor");
  });

  it("rejects a negative number", () => {
    expect(formErrors({ ...EMPTY_FORM, maxKm: "-5" }).km).toContain("no puede ser negativo");
  });

  it("reports every invalid group at the same time", () => {
    const errors = formErrors({
      ...EMPTY_FORM,
      minPrice: "5000",
      maxPrice: "1000",
      maxKm: "-5",
      maxYear: String(MIN_YEAR - 100),
    });
    expect(errors.price).toContain("Precio");
    expect(errors.km).toContain("Kilometraje");
    expect(errors.year).toContain("Año");
    expect(hasFormErrors(errors)).toBe(true);
  });

  it("accepts the first and last years allowed", () => {
    expect(formErrors({ ...EMPTY_FORM, minYear: String(MIN_YEAR), maxYear: String(maxYear()) }).year).toBeNull();
  });

  it.each([
    ["before 1900", { minYear: String(MIN_YEAR - 1) }],
    ["after next year", { maxYear: String(maxYear() + 1) }],
    ["far in the future", { minYear: String(maxYear() + 5), maxYear: String(maxYear() + 5) }],
  ])("rejects a year %s", (_label, change) => {
    expect(formErrors({ ...EMPTY_FORM, ...change }).year).toContain("debe estar entre");
  });
});
