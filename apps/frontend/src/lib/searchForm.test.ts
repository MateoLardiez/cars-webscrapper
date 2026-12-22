import { describe, expect, it } from "vitest";
import {
  EMPTY_FORM,
  filtersToForm,
  formErrors,
  formToFilters,
  hasFormErrors,
  isEmptyForm,
  MIN_YEAR,
  maxYear,
  openingForm,
  repeatSearchState,
  type SearchForm,
} from "./searchForm";

const FILLED_FORM: SearchForm = {
  minPrice: "0",
  maxPrice: "10000",
  minKm: "1000",
  maxKm: "100000",
  minYear: "2015",
  maxYear: "2020",
  transmission: "automatic",
  brand: "Ford",
  model: "Ka",
  includeColors: ["gris"],
  excludeColors: ["verde", "amarillo"],
};

describe("isEmptyForm", () => {
  it("is true only for a form with no field and no color set", () => {
    expect(isEmptyForm(EMPTY_FORM)).toBe(true);
    expect(isEmptyForm({ ...EMPTY_FORM, minKm: "0" })).toBe(false);
    expect(isEmptyForm({ ...EMPTY_FORM, transmission: "manual" })).toBe(false);
    expect(isEmptyForm({ ...EMPTY_FORM, excludeColors: ["rojo"] })).toBe(false);
  });
});

describe("filtersToForm", () => {
  it("gives back the form that produced the filters, zeros included", () => {
    expect(filtersToForm(formToFilters(FILLED_FORM))).toEqual(FILLED_FORM);
  });

  it("turns filters that accept anything into an empty form", () => {
    expect(filtersToForm(formToFilters(EMPTY_FORM))).toEqual(EMPTY_FORM);
  });
});

describe("openingForm", () => {
  const lastForm: SearchForm = { ...EMPTY_FORM, brand: "Fiat", maxPrice: "8000" };
  const lastFilters = formToFilters(lastForm);
  const repeat = repeatSearchState(formToFilters(FILLED_FORM));
  const idle = { running: false, filters: null };

  it("fills the form with the filters of a repeated search", () => {
    expect(openingForm(repeat, idle)).toEqual(FILLED_FORM);
  });

  it("prefers a repeated search over the last one, once it is over", () => {
    expect(openingForm(repeat, { running: false, filters: lastFilters })).toEqual(FILLED_FORM);
  });

  it("shows the filters of the running search, even when asked to repeat another", () => {
    expect(openingForm(repeat, { running: true, filters: lastFilters })).toEqual(lastForm);
  });

  it("shows the last used filters when there is nothing to repeat", () => {
    expect(openingForm(null, { running: false, filters: lastFilters })).toEqual(lastForm);
  });

  it.each([null, undefined, "text", {}, { filters: null }])("starts empty with the state %j", (state) => {
    expect(openingForm(state, idle)).toEqual(EMPTY_FORM);
  });
});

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

  it.each([
    ["15000", 15000],
    ["15.000", 15000],
    ["1.000.000", 1000000],
    [" 15.000 ", 15000],
  ])("reads %j as %d", (text, value) => {
    const filters = formToFilters({ ...EMPTY_FORM, maxPrice: text, maxKm: text });
    expect(filters).toMatchObject({ maxPriceUsd: value, maxKm: value });
  });

  it("does not read dots in a year", () => {
    expect(formToFilters({ ...EMPTY_FORM, minYear: "2.015" }).minYear).toBeNull();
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

  it.each(["15.5", "abc", "15,000", "1.00.000", "15.", ".500", "0.500", "1e5", "9".repeat(400)])(
    "rejects the price and km text %j",
    (text) => {
      const errors = formErrors({ ...EMPTY_FORM, minPrice: text, maxKm: text });
      expect(errors.price).toContain("Precio: usá solo números");
      expect(errors.km).toContain("Kilometraje: usá solo números");
    },
  );

  it.each(["2.015", "2015.5", "abc"])("rejects the year text %j", (text) => {
    expect(formErrors({ ...EMPTY_FORM, maxYear: text }).year).toBe("Año: usá solo números, sin puntos");
  });

  it("compares numbers written with thousands separators", () => {
    expect(formErrors({ ...EMPTY_FORM, minPrice: "15.000", maxPrice: "1.000.000" }).price).toBeNull();
    expect(formErrors({ ...EMPTY_FORM, minKm: "20.000", maxKm: "3000" }).km).toContain("mínimo es mayor");
  });

  it("rejects a negative number", () => {
    expect(formErrors({ ...EMPTY_FORM, maxKm: "-5" }).km).toContain("no puede ser negativo");
    expect(formErrors({ ...EMPTY_FORM, maxPrice: "150.000.000" }).price).toBe(
      "Precio: no puede ser mayor que 100.000.000"
    );
    expect(formErrors({ ...EMPTY_FORM, maxKm: "10.000.000" }).km).toBeNull();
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
