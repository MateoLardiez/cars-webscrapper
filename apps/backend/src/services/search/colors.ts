import { normalizeName } from "./catalog.js";

// The colors of the search form, each with the other names sites use for it.
// Names are written normalized: lowercase and without accents.
const PALETTE: Record<string, string[]> = {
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

// A color the site does publish but the palette does not have ("Dorado"). Unlike null,
// it is known: it is none of the colors a search can ask for.
export const OFF_PALETTE = "otro";

// The palette color for what a site shows, OFF_PALETTE when it has no equivalent, or null
// when it shows no color. With several colors ("Blanco, Negro") the first one wins.
export function canonicalColor(raw: string | null): string | null {
  if (raw === null) return null;
  const words = normalizeName(raw).split(/[^a-z]+/);
  for (const [i, word] of words.entries()) {
    // Two-word names first: "gris plata" is silver, not grey
    const color = BY_NAME.get(`${word} ${words[i + 1]}`) ?? BY_NAME.get(word);
    if (color !== undefined) return color;
  }
  return words.some((word) => word !== "") ? OFF_PALETTE : null;
}
