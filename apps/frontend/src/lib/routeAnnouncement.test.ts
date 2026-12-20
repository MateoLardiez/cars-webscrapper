import { describe, expect, it } from "vitest";
import { routeAnnouncement } from "./routeAnnouncement.js";

describe("routeAnnouncement", () => {
  it("does not announce the title of the initial load", () => {
    expect(routeAnnouncement(null, "Buscar autos · Autos Scraper")).toBeNull();
  });

  it("announces a new title", () => {
    expect(routeAnnouncement("Buscar autos · Autos Scraper", "Historial · Autos Scraper")).toBe(
      "Historial · Autos Scraper"
    );
  });

  it("announces the title a detail page completes after loading", () => {
    expect(
      routeAnnouncement("Búsqueda #3 · Autos Scraper", "Búsqueda #3: Toyota · Autos Scraper")
    ).toBe("Búsqueda #3: Toyota · Autos Scraper");
  });

  it("does not repeat an unchanged title", () => {
    expect(routeAnnouncement("Historial · Autos Scraper", "Historial · Autos Scraper")).toBeNull();
  });
});
