import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { searchController } from "../src/controllers/searchController.js";
import { searchRepository } from "../src/repositories/searchRepository.js";
import { runSearch } from "../src/services/searchService.js";

vi.mock("../src/repositories/searchRepository.js", () => ({
  searchRepository: { findById: vi.fn() },
}));

vi.mock("../src/services/searchService.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/searchService.js")>()),
  runSearch: vi.fn(),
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
    expect(res.json).toHaveBeenCalledWith({ error: "Id inválido" });
    expect(searchRepository.findById).not.toHaveBeenCalled();
  });

  it("answers 404 for a valid id that does not exist", async () => {
    vi.mocked(searchRepository.findById).mockResolvedValue(null);
    const res = fakeResponse();
    await searchController.getById(requestWithId("999"), res as unknown as Response);
    expect(searchRepository.findById).toHaveBeenCalledWith(999);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "No existe la búsqueda" });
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

describe("searchController.create concurrency limit", () => {
  const createRequest = { body: {} } as unknown as Request;
  let finishers: (() => void)[];

  // Each search stays running until the test finishes it
  function startSearch() {
    const res = fakeResponse();
    const done = searchController.create(createRequest, res as unknown as Response);
    return { res, done };
  }

  beforeEach(() => {
    vi.stubEnv("MAX_CONCURRENT_SEARCHES", "2");
    finishers = [];
    vi.mocked(runSearch).mockReset();
    vi.mocked(runSearch).mockImplementation(() => new Promise<void>((resolve) => finishers.push(resolve)));
  });

  afterEach(async () => {
    finishers.forEach((finish) => finish());
    // Let the controllers run their `finally` so the next test starts with every slot free
    await new Promise((resolve) => setImmediate(resolve));
    vi.unstubAllEnvs();
  });

  it("answers 429 without running the search once the maximum is reached", async () => {
    const first = startSearch();
    const second = startSearch();
    const third = startSearch();
    await third.done;
    expect(third.res.status).toHaveBeenCalledWith(429);
    expect(third.res.json).toHaveBeenCalledWith({ error: "Hay demasiadas búsquedas en curso, probá en unos minutos" });
    expect(runSearch).toHaveBeenCalledTimes(2);
    finishers.forEach((finish) => finish());
    await Promise.all([first.done, second.done]);
  });

  it("frees the slot when a search ends", async () => {
    const first = startSearch();
    startSearch();
    finishers[0]?.();
    await first.done;
    const next = startSearch();
    await Promise.resolve();
    expect(next.res.status).not.toHaveBeenCalled();
    expect(runSearch).toHaveBeenCalledTimes(3);
  });

  it("frees the slot when a search throws", async () => {
    vi.stubEnv("MAX_CONCURRENT_SEARCHES", "1");
    vi.mocked(runSearch).mockRejectedValueOnce(new Error("boom"));
    const failing = startSearch();
    await expect(failing.done).rejects.toThrow("boom");
    const next = startSearch();
    await Promise.resolve();
    expect(next.res.status).not.toHaveBeenCalled();
    expect(runSearch).toHaveBeenCalledTimes(2);
  });

  it("uses the default of 2 when the variable is invalid", async () => {
    vi.stubEnv("MAX_CONCURRENT_SEARCHES", "abc");
    startSearch();
    startSearch();
    const third = startSearch();
    await third.done;
    expect(third.res.status).toHaveBeenCalledWith(429);
  });
});
