// A count with its noun: the singular only for exactly one, so "1 auto" but "0 autos" and "2 autos"
export function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
