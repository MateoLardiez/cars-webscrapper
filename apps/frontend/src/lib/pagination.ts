import { counted } from "./counted";

export const PAGE_SIZE = 50;

export interface Page<T> {
  items: T[];
  page: number;
  pageCount: number;
  /** 1-based position of the first and last item, both 0 without items */
  from: number;
  to: number;
  total: number;
}

export function paginate<T>(all: T[], requested: number): Page<T> {
  const total = all.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(requested, 1), pageCount);
  const start = (page - 1) * PAGE_SIZE;
  const items = all.slice(start, start + PAGE_SIZE);
  return { items, page, pageCount, from: total === 0 ? 0 : start + 1, to: start + items.length, total };
}

export function describeRange({ pageCount, from, to, total }: Page<unknown>): string {
  const cars = counted(total, "auto", "autos");
  return pageCount === 1 ? cars : `Mostrando ${from} a ${to} de ${cars}`;
}
