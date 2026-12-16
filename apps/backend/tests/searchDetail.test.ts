import { describe, expect, it } from "vitest";
import type { SearchFilters } from "@cars-webscrapper/shared";
import { toSearchDetail } from "../src/services/search/searchDetail.js";

const filters: SearchFilters = {
  minPriceUsd: null,
  maxPriceUsd: 25000,
  minKm: null,
  maxKm: null,
  minYear: null,
  maxYear: null,
  transmission: "manual",
  includeColors: ["Blanco"],
  excludeColors: [],
  brand: "Toyota",
  model: "Corolla",
};

describe("toSearchDetail", () => {
  it("parses the stored filters and maps the site rows", () => {
    const detail = toSearchDetail({
      id: 1,
      query: "Toyota Corolla",
      filters: JSON.stringify(filters),
      sites: [
        { id: 10, searchId: 1, site: "kavak", status: "done", carsFound: 3, unreadable: 1, missingData: 4, reason: null, truncated: true },
        { id: 11, searchId: 1, site: "carone", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: "timeout", truncated: false },
      ],
      cars: [],
    });

    expect(detail.filters).toEqual(filters);
    // `truncated` is only present when true, as in the `site_status` event
    expect(detail.sites).toStrictEqual([
      { site: "kavak", status: "done", carsFound: 3, unreadable: 1, missingData: 4, reason: null, truncated: true },
      { site: "carone", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: "timeout" },
    ]);
    // The rest of the row is kept as it was
    expect(detail.id).toBe(1);
    expect(detail.query).toBe("Toyota Corolla");
    expect(detail.cars).toEqual([]);
  });

  it("returns null filters and no sites for searches saved before they were stored", () => {
    const detail = toSearchDetail({ id: 2, filters: null, sites: [] });

    expect(detail.filters).toBeNull();
    expect(detail.sites).toEqual([]);
  });
});
