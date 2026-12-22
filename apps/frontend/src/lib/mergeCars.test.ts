import { describe, expect, it } from "vitest";
import type { Car } from "@cars-webscrapper/shared";
import { mergeCars } from "./mergeCars.js";

function car(id: number, overrides: Partial<Car> = {}): Car {
  return {
    id,
    searchId: 1,
    name: `auto ${id}`,
    model: null,
    year: 2020,
    km: 10000,
    priceOriginal: null,
    currencyOriginal: null,
    priceUsd: 15000,
    transmission: "manual",
    color: null,
    characteristics: null,
    link: `https://example.com/${id}`,
    site: "kavak",
    savedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("mergeCars", () => {
  it("keeps the same object for a car already loaded", () => {
    const first = car(1);
    const merged = mergeCars([first], [car(1)]);

    expect(merged[0]).toBe(first);
  });

  it("adds the new cars after the loaded ones", () => {
    const first = car(1);
    const second = car(2);
    const merged = mergeCars([first], [car(1), second]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toBe(first);
    expect(merged[1]).toBe(second);
  });

  it("returns the previous array when no car is new", () => {
    const previous = [car(1), car(2)];

    expect(mergeCars(previous, [car(1), car(2)])).toBe(previous);
  });

  it("returns the incoming cars when nothing was loaded yet", () => {
    const incoming = [car(1), car(2)];

    expect(mergeCars([], incoming)).toEqual(incoming);
  });
});
