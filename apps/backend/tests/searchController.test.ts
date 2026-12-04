import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { searchController } from "../src/controllers/searchController.js";
import { searchRepository } from "../src/repositories/searchRepository.js";

vi.mock("../src/repositories/searchRepository.js", () => ({
  searchRepository: { findById: vi.fn() },
}));

function fakeResponse() {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

function requestWithId(id: string): Request {
  return { params: { id } } as unknown as Request;
}

describe("searchController.getById", () => {
  beforeEach(() => {
    vi.mocked(searchRepository.findById).mockReset();
  });

  it.each(["abc", "-1", "1.5", "0"])("answers 400 for id %s without querying the repository", async (id) => {
    const res = fakeResponse();
    await searchController.getById(requestWithId(id), res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Invalid id" });
    expect(searchRepository.findById).not.toHaveBeenCalled();
  });

  it("answers 404 for a valid id that does not exist", async () => {
    vi.mocked(searchRepository.findById).mockResolvedValue(null);
    const res = fakeResponse();
    await searchController.getById(requestWithId("999"), res as unknown as Response);
    expect(searchRepository.findById).toHaveBeenCalledWith(999);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "Not found" });
  });

  it("answers 200 with the search for an existing id", async () => {
    const search = { id: 3, cars: [], filters: null, sites: [] };
    vi.mocked(searchRepository.findById).mockResolvedValue(search as never);
    const res = fakeResponse();
    await searchController.getById(requestWithId("3"), res as unknown as Response);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(search);
  });

  it("returns cars with canonical transmission, including rows saved with raw site text", async () => {
    vi.mocked(searchRepository.findById).mockResolvedValue({
      id: 1,
      filters: null,
      sites: [],
      cars: [
        { id: 10, transmission: "Automático" },
        { id: 11, transmission: "Manual" },
        { id: 12, transmission: null },
      ],
    } as never);
    const res = fakeResponse();
    await searchController.getById(requestWithId("1"), res as unknown as Response);
    const body = res.json.mock.calls[0]?.[0] as { cars: { transmission: string | null }[] };
    expect(body.cars.map((car) => car.transmission)).toEqual(["automatic", "manual", null]);
  });
});
