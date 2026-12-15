import type { PaletteColor } from "@cars-webscrapper/shared";
import { normalizeName } from "./catalog.js";

// The colors of the search form, each with the other names sites use for it.
// Names are written normalized: lowercase and without accents.
// Typed on the shared list, so a color missing here fails the type check.
export const PALETTE: Record<PaletteColor, string[]> = {
  blanco: ["blanco", "blanca", "white"],
  negro: ["negro", "negra", "black"],
  gris: ["gris", "grafito", "plomo", "gray", "grey"],
  plata: ["plata", "plateado", "plateada", "silver", "cinza", "gris plata", "gris plateado"],
  rojo: ["rojo", "roja", "red"],
  azul: ["azul", "celeste", "blue"],
  verde: ["verde", "green"],
  amarillo: ["amarillo", "amarilla", "yellow"],
  naranja: ["naranja", "anaranjado", "orange"],
  "marrón": ["marron", "cafe", "chocolate", "brown"],
  beige: ["beige"],
  "bordó": ["bordo", "borravino", "bordeaux", "vino tinto"],
};

const BY_NAME = new Map(
  Object.entries(PALETTE).flatMap(([color, names]) => names.map((name) => [name, color] as const))
);

// Every palette color in what a site shows ("Blanco, Negro"), in order. Empty when it
// publishes a color the palette does not have ("Dorado"), null when it publishes none.
export function canonicalColors(raw: string | null): string[] | null {
  if (raw === null) return null;
  const words = normalizeName(raw).split(/[^a-z]+/).filter((word) => word !== "");
  if (words.length === 0) return null;
  const colors: string[] = [];
  for (let i = 0; i < words.length; i++) {
    // Two-word names first: "gris plata" is silver, not grey and silver
    const pair = BY_NAME.get(`${words[i]} ${words[i + 1]}`);
    const color = pair ?? BY_NAME.get(words[i] ?? "");
    if (pair !== undefined) i++;
    if (color !== undefined) colors.push(color);
  }
  return colors;
}

// The main palette color, the first one the site names, or null when there is none
export function canonicalColor(raw: string | null): string | null {
  return canonicalColors(raw)?.[0] ?? null;
}
