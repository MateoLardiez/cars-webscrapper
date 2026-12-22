import { describe, expect, it } from "vitest";
import { nextSort, sortCars } from "./carSort.js";
import { paginate } from "./pagination.js";

const car = (priceUsd: number | null) => ({ priceUsd, year: null, km: null });

describe("sortCars", () => {
  it("keeps the arrival order without a sort", () => {
    const cars = [car(3), car(1)];
    expect(sortCars(cars, null)).toBe(cars);
  });

  it("puts cars without the value last in both directions", () => {
    const cars = [car(null), car(2), car(1)];
    expect(sortCars(cars, { key: "priceUsd", dir: "asc" })).toEqual([car(1), car(2), car(null)]);
    expect(sortCars(cars, { key: "priceUsd", dir: "desc" })).toEqual([car(2), car(1), car(null)]);
  });

  it("orders all the cars before they are cut into pages", () => {
    const cars = Array.from({ length: 120 }, (_, i) => car(120 - i));
    const { items } = paginate(sortCars(cars, { key: "priceUsd", dir: "asc" }), 1);
    expect(items[0]).toEqual(car(1));
    expect(items.at(-1)).toEqual(car(50));
  });
});

describe("nextSort", () => {
  it("cycles ascending, descending and arrival order", () => {
    const asc = nextSort(null, "km");
    const desc = nextSort(asc, "km");
    expect(asc).toEqual({ key: "km", dir: "asc" });
    expect(desc).toEqual({ key: "km", dir: "desc" });
    expect(nextSort(desc, "km")).toBeNull();
  });

  it("starts ascending on another column", () => {
    expect(nextSort({ key: "km", dir: "desc" }, "year")).toEqual({ key: "year", dir: "asc" });
  });
});
