import type { Car } from "@cars-webscrapper/shared";

// Keeps the car objects already loaded and takes from `incoming` only the new ones.
// React.memo compares props by reference, so a kept object keeps its row from repainting.
// Returns `previous` itself when nothing changed, so the table does not re-render either.
export function mergeCars(previous: Car[], incoming: Car[]): Car[] {
  const known = new Map(previous.map((car) => [car.id, car]));
  const merged = incoming.map((car) => known.get(car.id) ?? car);
  const unchanged =
    merged.length === previous.length && merged.every((car, i) => car === previous[i]);
  return unchanged ? previous : merged;
}
