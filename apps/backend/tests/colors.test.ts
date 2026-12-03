import { describe, expect, it } from "vitest";
import { canonicalColor, OFF_PALETTE } from "../src/services/search/colors.js";

describe("canonicalColor", () => {
  it.each([
    "blanco",
    "negro",
    "gris",
    "plata",
    "rojo",
    "azul",
    "verde",
    "amarillo",
    "naranja",
    "marrón",
    "beige",
    "bordó",
  ])("keeps the palette color %s", (color) => {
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

  it.each(["Otro", "Dorado", "Violeta", "Grisáceo", "constructor"])("marks %s as off the palette", (raw) => {
    expect(canonicalColor(raw)).toBe(OFF_PALETTE);
  });

  it.each(["", "   ", "-"])("treats %j as no color published", (raw) => {
    expect(canonicalColor(raw)).toBeNull();
  });

  it("keeps an unknown color unknown", () => {
    expect(canonicalColor(null)).toBeNull();
  });
});
