import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

vi.mock("../src/repositories/searchRepository.js", () => ({
  searchRepository: {
    findById: vi.fn(async () => ({
      id: 1,
      cars: [
        { id: 10, transmission: "Automático" },
        { id: 11, transmission: "Manual" },
        { id: 12, transmission: null },
      ],
    })),
  },
}));

const { searchController } = await import("../src/controllers/searchController.js");

describe("searchController.getById", () => {
  it("returns cars with canonical transmission, including rows saved with raw site text", async () => {
    const json = vi.fn();
    const res = { json, status: vi.fn(() => res) } as unknown as Response;

    await searchController.getById({ params: { id: "1" } } as unknown as Request, res);

    const body = json.mock.calls[0]?.[0] as { cars: { transmission: string | null }[] };
    expect(body.cars.map((car) => car.transmission)).toEqual(["automatic", "manual", null]);
  });
});
