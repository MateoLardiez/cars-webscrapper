import { describe, expect, it } from "vitest";
import { siteName } from "@cars-webscrapper/shared";

describe("siteName", () => {
  it.each([
    ["kavak", "Kavak"],
    ["carone", "CarOne"],
    ["grupoquijada", "Grupo Quijada"],
    ["avec", "AVEC"],
    ["autocity", "Autocity"],
    ["autonorte", "Autonorte Pilar"],
    ["tutecars", "TuteCars"],
    ["kansai", "Toyota Kansai"],
    ["giroautomotor", "Giro Automotor"],
    ["sanblas", "San Blas Auto"],
    ["caballito", "Caballito Automotores"],
    ["autopremium", "Autopremium"],
  ])("names %s as %s", (id, name) => {
    expect(siteName(id)).toBe(name);
  });

  it("returns an unknown id as it is", () => {
    expect(siteName("nuevositio")).toBe("nuevositio");
    expect(siteName("toString")).toBe("toString");
  });
});
