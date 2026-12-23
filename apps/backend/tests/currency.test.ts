import { afterEach, describe, expect, it, vi } from "vitest";
import { createRateCache, createUsdConverter, currencyByAmount } from "../src/services/search/currency.js";

function fakeFetch(responses: Response[]) {
  const urls: string[] = [];
  const fn: typeof fetch = async (input) => {
    urls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  };
  return { fn, urls };
}

const rates = (usd: number) => Response.json({ rates: { USD: usd } });

function converter(fn: typeof fetch, extra: Parameters<typeof createUsdConverter>[0] = {}) {
  return createUsdConverter({ fetchFn: fn, cache: createRateCache(), ...extra });
}

afterEach(() => vi.restoreAllMocks());

describe("currencyByAmount", () => {
  it.each<[number, string]>([
    [11_000, "USD"],
    [999_999, "USD"],
    [1_000_000, "ARS"],
    [25_000_000, "ARS"],
  ])("reads %d as %s", (amount, currency) => {
    expect(currencyByAmount(amount)).toBe(currency);
  });
});

describe("createUsdConverter", () => {
  it("returns USD amounts without a request", async () => {
    const { fn, urls } = fakeFetch([]);
    expect(await converter(fn).toUsd(500, "usd")).toBe(500);
    expect(urls).toEqual([]);
  });

  it("converts and rounds to cents", async () => {
    const { fn } = fakeFetch([rates(0.000823)]);
    expect(await converter(fn).toUsd(12_140_000, "ARS")).toBe(9991.22);
  });

  it("fetches each currency rate once, even for concurrent calls", async () => {
    const { fn, urls } = fakeFetch([rates(0.001)]);
    const { toUsd } = converter(fn);
    const results = await Promise.all([toUsd(1000, "ARS"), toUsd(2000, "ars")]);
    expect(results).toEqual([1, 2]);
    expect(urls).toEqual(["https://api.exchangerate-api.com/v4/latest/ARS"]);
  });

  it("does not cache a failed request", async () => {
    const { fn, urls } = fakeFetch([new Response("", { status: 500 }), rates(0.001)]);
    const { toUsd } = converter(fn);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(toUsd(1000, "ARS")).rejects.toThrow(new Error("No se pudo obtener la cotización de ARS"));
    expect(log).toHaveBeenCalledWith(expect.any(String), new Error("HTTP 500"));
    log.mockRestore();
    expect(await toUsd(1000, "ARS")).toBe(1);
    expect(urls).toHaveLength(2);
  });

  it("does not show the raw error of a body that is not a rate table", async () => {
    const { fn } = fakeFetch([new Response("<html>not json</html>", { status: 200 })]);
    const { toUsd } = converter(fn);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(toUsd(1000, "ARS")).rejects.toThrow(new Error("No se pudo obtener la cotización de ARS"));
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("exposes the raw rate", async () => {
    const { fn } = fakeFetch([rates(0.000646)]);
    const { usdRate } = converter(fn);
    expect(await usdRate("ARS")).toBe(0.000646);
    expect(await usdRate("USD")).toBe(1);
  });

  it("fails when the request never answers", async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const { usdRate } = converter(hanging, { timeoutMs: 20 });
    await expect(usdRate("ARS")).rejects.toThrow("No se pudo obtener la cotización de ARS");
  });

  it("stops waiting for a rate when its signal aborts, without waiting for the timeout", async () => {
    const never: typeof fetch = () => new Promise(() => {});
    const abort = new AbortController();
    const { toUsd } = converter(never, { signal: abort.signal, timeoutMs: 60_000 });
    const pending = toUsd(1000, "ARS");
    abort.abort(new Error("search cancelled"));
    await expect(pending).rejects.toThrow("search cancelled");
  });

  it("starts no request when the signal is already aborted", async () => {
    const { fn, urls } = fakeFetch([]);
    const { usdRate } = converter(fn, { signal: AbortSignal.abort(new Error("search cancelled")) });
    await expect(usdRate("ARS")).rejects.toThrow("search cancelled");
    expect(urls).toEqual([]);
  });

  describe("cache", () => {
    it("shares the rate between converters within the TTL", async () => {
      const { fn, urls } = fakeFetch([rates(0.001)]);
      const cache = createRateCache();
      let time = 0;
      const options = { cache, now: () => time, ttlMs: 1000 };
      await converter(fn, options).usdRate("ARS");
      time = 999;
      expect(await converter(fn, options).usdRate("ARS")).toBe(0.001);
      expect(urls).toHaveLength(1);
    });

    it("fetches again once the TTL has passed", async () => {
      const { fn, urls } = fakeFetch([rates(0.001), rates(0.002)]);
      let time = 0;
      const options = { cache: createRateCache(), now: () => time, ttlMs: 1000 };
      expect(await converter(fn, options).usdRate("ARS")).toBe(0.001);
      time = 1000;
      expect(await converter(fn, options).usdRate("ARS")).toBe(0.002);
      expect(urls).toHaveLength(2);
    });

    it("keeps one rate for the whole life of a converter", async () => {
      const { fn, urls } = fakeFetch([rates(0.001), rates(0.002)]);
      let time = 0;
      const { usdRate } = converter(fn, { now: () => time, ttlMs: 1000 });
      expect(await usdRate("ARS")).toBe(0.001);
      time = 5000;
      expect(await usdRate("ARS")).toBe(0.001);
      expect(urls).toHaveLength(1);
    });

    it("uses the expired rate when the refresh fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { fn, urls } = fakeFetch([rates(0.001), new Response("", { status: 503 })]);
      let time = 0;
      const options = { cache: createRateCache(), now: () => time, ttlMs: 1000 };
      await converter(fn, options).usdRate("ARS");
      time = 5000;
      expect(await converter(fn, options).usdRate("ARS")).toBe(0.001);
      expect(urls).toHaveLength(2);
      expect(warn).toHaveBeenCalledOnce();
    });
  });
});
