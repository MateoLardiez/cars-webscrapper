import type { Car } from "@cars-webscrapper/shared";

export type SortKey = "year" | "km" | "priceUsd";
export type SortDir = "asc" | "desc";
export interface Sort {
  key: SortKey;
  dir: SortDir;
}

export function sortCars<T extends Pick<Car, SortKey>>(cars: T[], sort: Sort | null): T[] {
  if (!sort) return cars;
  const { key, dir } = sort;
  const factor = dir === "asc" ? 1 : -1;
  // Los autos sin ese dato siempre van al final, sin importar la dirección.
  return [...cars].sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return (av - bv) * factor;
  });
}

// Ciclo de clic: ascendente, descendente, orden original.
export function nextSort(prev: Sort | null, key: SortKey): Sort | null {
  if (!prev || prev.key !== key) return { key, dir: "asc" };
  if (prev.dir === "asc") return { key, dir: "desc" };
  return null;
}
