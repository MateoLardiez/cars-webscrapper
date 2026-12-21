import type { Car, SearchFilters } from "@cars-webscrapper/shared";

// Null filters: a search saved before they were stored
export function filtersByColor(filters: SearchFilters | null): boolean {
  return filters !== null && (filters.includeColors.length > 0 || filters.excludeColors.length > 0);
}

// Without a color filter, a column with only dashes would just take space
export function showsColorColumn(cars: Pick<Car, "color">[], colorFiltered: boolean): boolean {
  return colorFiltered || cars.some((car) => car.color);
}

// A color search keeps cars with no color (none published, or one outside the palette)
export function colorText(color: string | null, colorFiltered: boolean): string {
  return color ?? (colorFiltered ? "Color sin verificar" : "—");
}
