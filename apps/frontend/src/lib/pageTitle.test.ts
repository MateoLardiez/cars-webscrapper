import { describe, expect, it } from "vitest";
import { pageTitle, searchDetailTitle } from "./pageTitle.js";

describe("pageTitle", () => {
  it("adds the app name after the page name", () => {
    expect(pageTitle("Historial")).toBe("Historial · Autos Scraper");
  });
});

describe("searchDetailTitle", () => {
  it("names a loaded search by its number and description", () => {
    const state = { status: "loaded", data: { id: 7, query: "Toyota Corolla" } } as const;

    expect(searchDetailTitle(state, 7)).toBe("Búsqueda #7: Toyota Corolla");
  });

  it("uses the number alone until the description is known", () => {
    expect(searchDetailTitle({ status: "loading" }, 7)).toBe("Búsqueda #7");
    expect(searchDetailTitle({ status: "error" }, 7)).toBe("Búsqueda #7");
  });

  it("says the search was not found", () => {
    expect(searchDetailTitle({ status: "missing" }, 7)).toBe("Búsqueda no encontrada");
    expect(searchDetailTitle({ status: "missing" }, null)).toBe("Búsqueda no encontrada");
  });
});
