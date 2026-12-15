import { describe, expect, it } from "vitest";
import { PALETTE_COLORS } from "@cars-webscrapper/shared";
import { PALETTE, canonicalColor, canonicalColors } from "../src/services/search/colors.js";

describe("PALETTE", () => {
  it("has the same colors as the shared list", () => {
    expect(Object.keys(PALETTE).sort()).toEqual([...PALETTE_COLORS].sort());
  });

  it.each(PALETTE_COLORS)("has synonyms for %s", (color) => {
    expect(PALETTE[color].length).toBeGreaterThan(0);
  });
});

describe("canonicalColor", () => {
  it.each(PALETTE_COLORS)("keeps the palette color %s", (color) => {
    expect(canonicalColor(color)).toBe(color);
  });

  it.each([
    ["Plateado", "plata"],
    ["Silver", "plata"],
    ["Cinza Silverstone", "plata"],
    ["Gris Plata", "plata"],
    ["Gris plateado", "plata"],
    ["Gris oscuro", "gris"],
    ["Grafito", "gris"],
    ["Café", "marrón"],
    ["Chocolate", "marrón"],
    ["MARRON", "marrón"],
    ["Borravino", "bordó"],
    ["Bordo", "bordó"],
    ["Celeste", "azul"],
    ["Blanca", "blanco"],
    ["  VERDE   Oscuro ", "verde"],
  ])("maps %s to %s", (raw, expected) => {
    expect(canonicalColor(raw)).toBe(expected);
  });

  it.each([
    ["Blanco, Negro", "blanco"],
    ["Naranja negro", "naranja"],
    ["Negro/Gris", "negro"],
    ["Dorado, Negro", "negro"],
  ])("takes the first known color of %s", (raw, expected) => {
    expect(canonicalColor(raw)).toBe(expected);
  });

  it.each(["Otro", "Dorado", "Violeta", "Grisáceo", "constructor"])("has no palette color for %s", (raw) => {
    expect(canonicalColor(raw)).toBeNull();
    expect(canonicalColors(raw)).toEqual([]);
  });

  it.each(["", "   ", "-"])("treats %j as no color published", (raw) => {
    expect(canonicalColors(raw)).toBeNull();
  });

  it.each([
    ["Blanco, Negro", ["blanco", "negro"]],
    ["Negro/Gris", ["negro", "gris"]],
    ["Dorado, Negro", ["negro"]],
    ["Gris Plata", ["plata"]],
    ["Gris plata, Negro", ["plata", "negro"]],
  ])("lists every palette color of %s", (raw, expected) => {
    expect(canonicalColors(raw)).toEqual(expected);
  });

  it("keeps an unknown color unknown", () => {
    expect(canonicalColor(null)).toBeNull();
  });
});
