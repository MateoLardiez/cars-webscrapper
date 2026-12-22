import { describe, expect, it } from "vitest";
import { describeRange, paginate } from "./pagination.js";

const numbers = (length: number) => Array.from({ length }, (_, i) => i + 1);

describe("paginate", () => {
  it("returns at most 50 items of 500", () => {
    const page = paginate(numbers(500), 2);
    expect(page.items).toEqual(numbers(100).slice(50));
    expect(page).toMatchObject({ page: 2, pageCount: 10, from: 51, to: 100, total: 500 });
  });

  it("has a single page with 50 items or less", () => {
    expect(paginate(numbers(50), 1).pageCount).toBe(1);
    expect(paginate(numbers(51), 1).pageCount).toBe(2);
  });

  it("keeps the page when more items arrive", () => {
    expect(paginate(numbers(60), 2).page).toBe(2);
    expect(paginate(numbers(200), 2).page).toBe(2);
  });

  it("falls back to the last page that exists", () => {
    expect(paginate(numbers(60), 5)).toMatchObject({ page: 2, from: 51, to: 60 });
    expect(paginate([], 5)).toMatchObject({ page: 1, pageCount: 1, from: 0, to: 0 });
  });
});

describe("describeRange", () => {
  it("shows only the total when everything fits in one page", () => {
    expect(describeRange(paginate(numbers(1), 1))).toBe("1 auto");
    expect(describeRange(paginate(numbers(50), 1))).toBe("50 autos");
  });

  it("shows the range and the total with several pages", () => {
    expect(describeRange(paginate(numbers(480), 10))).toBe("Mostrando 451 a 480 de 480 autos");
  });
});
