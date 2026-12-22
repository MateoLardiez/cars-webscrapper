// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Car, SearchDetail } from "@cars-webscrapper/shared";
import { getSearch } from "../lib/api.js";
import { HttpError } from "../lib/loadError.js";
import { useSearchDetail } from "./useSearchDetail.js";

vi.mock("../lib/api.js", () => ({ getSearch: vi.fn() }));

const getSearchMock = vi.mocked(getSearch);

function searchOf(status: SearchDetail["status"], cars: Car[] = []) {
  return {
    id: 7,
    createdAt: "2026-01-01T00:00:00.000Z",
    query: "",
    sourceUrl: "",
    status,
    failureReason: null,
    durationMs: null,
    carsFound: cars.length,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheCreationTokens: null,
    costUsd: null,
    filters: null,
    sites: [],
    cars,
  };
}

function car(id: number): Car {
  return {
    id,
    searchId: 7,
    name: `Auto ${id}`,
    model: null,
    year: 2020,
    km: 10000,
    priceOriginal: null,
    currencyOriginal: null,
    priceUsd: 15000,
    transmission: null,
    color: null,
    characteristics: null,
    link: "https://example.com/auto",
    site: "kavak",
    savedAt: "2026-01-01T00:00:00.000Z",
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useSearchDetail", () => {
  it("shows the search and its cars once it is loaded", async () => {
    getSearchMock.mockResolvedValue(searchOf("done", [car(1)]));

    const { result } = renderHook(() => useSearchDetail(7));
    expect(result.current.state).toEqual({ status: "loading" });

    await waitFor(() => expect(result.current.state.status).toBe("loaded"));
    expect(result.current.state).toMatchObject({ status: "loaded", data: { id: 7, status: "done", cars: [car(1)] } });
    expect(getSearchMock).toHaveBeenCalledWith(7);
  });

  it("reports a missing search when the server does not find it", async () => {
    getSearchMock.mockRejectedValue(new HttpError(404));

    const { result } = renderHook(() => useSearchDetail(99));

    await waitFor(() => expect(result.current.state).toEqual({ status: "missing" }));
  });

  it("does not request anything without an id", () => {
    const { result } = renderHook(() => useSearchDetail(null));

    expect(result.current.state).toEqual({ status: "missing" });
    expect(getSearchMock).not.toHaveBeenCalled();
  });

  it("reports an error, and loads the search again on retry", async () => {
    getSearchMock.mockRejectedValueOnce(new HttpError(500)).mockResolvedValueOnce(searchOf("done"));

    const { result } = renderHook(() => useSearchDetail(7));
    await waitFor(() => expect(result.current.state).toEqual({ status: "error" }));

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.state.status).toBe("loaded"));
    expect(getSearchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps reading a running search until it ends, then stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getSearchMock
      .mockResolvedValueOnce(searchOf("running", [car(1)]))
      .mockResolvedValueOnce(searchOf("done", [car(1), car(2)]));

    const { result } = renderHook(() => useSearchDetail(7));
    await waitFor(() => expect(result.current.state).toMatchObject({ data: { status: "running" } }));

    await act(() => vi.advanceTimersByTimeAsync(3000));

    await waitFor(() =>
      expect(result.current.state).toMatchObject({ data: { status: "done", cars: [car(1), car(2)] } }),
    );
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(getSearchMock).toHaveBeenCalledTimes(2);
  });
});
