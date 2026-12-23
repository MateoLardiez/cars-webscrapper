import { z } from "zod";
import { SafeError } from "./failureReason.js";

const RatesSchema = z.object({ rates: z.record(z.string(), z.number()) });

export type ToUsd = (amount: number, currency: string) => Promise<number>;
// USD for one unit of `currency`
export type UsdRate = (currency: string) => Promise<number>;

export interface UsdConverter {
  toUsd: ToUsd;
  usdRate: UsdRate;
}

const MIN_ARS_AMOUNT = 1_000_000;

// Sites mislabel prices (dollars shown as "$"), so the amount alone decides the
// currency of a listed price
export function currencyByAmount(amount: number): "ARS" | "USD" {
  return amount < MIN_ARS_AMOUNT ? "USD" : "ARS";
}

const REQUEST_TIMEOUT_MS = 10_000;
const RATE_TTL_MS = 60 * 60 * 1000;

interface CachedRate {
  rate: number;
  fetchedAt: number;
}

export interface RateCache {
  rates: Map<string, CachedRate>;
  inflight: Map<string, Promise<number>>;
}

export function createRateCache(): RateCache {
  return { rates: new Map(), inflight: new Map() };
}

// Shared by every search in this process
const sharedCache = createRateCache();

export interface UsdConverterOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
  cache?: RateCache;
  timeoutMs?: number;
  ttlMs?: number;
  // Aborting it stops every wait for a rate of this converter
  signal?: AbortSignal;
}

// Rejects as soon as the signal aborts. Only the wait stops: the request keeps running,
// because other searches may be waiting for the same rate. An aborted signal starts no
// request, so no promise is left without a handler
function untilAborted<T>(start: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return start();
  if (signal.aborted) return Promise.reject(signal.reason);
  const promise = start();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export function createUsdConverter(options: UsdConverterOptions = {}): UsdConverter {
  const {
    fetchFn = fetch,
    now = Date.now,
    cache = sharedCache,
    timeoutMs = REQUEST_TIMEOUT_MS,
    ttlMs = RATE_TTL_MS,
    signal,
  } = options;

  const pinnedRates = new Map<string, Promise<number>>();

  const fetchRate = async (currency: string): Promise<number> => {
    try {
      const res = await fetchFn(`https://api.exchangerate-api.com/v4/latest/${currency}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rate = RatesSchema.parse(await res.json()).rates["USD"];
      if (rate === undefined) throw new Error("la respuesta no trae la cotización en USD");
      return rate;
    } catch (err) {
      // The cause (a fetch, JSON or schema error) stays in the log, out of the UI
      console.error(`Exchange rate request for ${currency} failed:`, err);
      throw new SafeError(`No se pudo obtener la cotización de ${currency}`, { cause: err });
    }
  };

  const refreshRate = (code: string): Promise<number> => {
    const pending = cache.inflight.get(code);
    if (pending) return pending;
    const request = fetchRate(code)
      .then((rate) => {
        cache.rates.set(code, { rate, fetchedAt: now() });
        return rate;
      })
      .catch((err: unknown) => {
        // A failed request is not cached: fall back to an expired rate if there is one
        const stale = cache.rates.get(code);
        if (stale === undefined) throw err;
        console.warn(
          `${err instanceof Error ? err.message : String(err)}. Using the expired rate for ${code}.`,
        );
        return stale.rate;
      })
      .finally(() => cache.inflight.delete(code));
    cache.inflight.set(code, request);
    return request;
  };

  const rateOf = async (currency: string): Promise<number> => {
    const code = currency.toUpperCase();
    if (code === "USD") return 1;
    // A converter belongs to one search: it keeps the first rate it got, so the
    // price limits sent to a site and the listings converted later use the same rate
    const pinned = pinnedRates.get(code);
    if (pinned !== undefined) return pinned;
    const cached = cache.rates.get(code);
    const rate =
      cached !== undefined && now() - cached.fetchedAt < ttlMs
        ? Promise.resolve(cached.rate)
        : refreshRate(code);
    pinnedRates.set(code, rate);
    // Do not pin a failure: the next listing can retry
    rate.catch(() => pinnedRates.delete(code));
    return rate;
  };

  const usdRate: UsdRate = (currency) => untilAborted(() => rateOf(currency), signal);

  const toUsd: ToUsd = async (amount, currency) =>
    Math.round(amount * (await usdRate(currency)) * 100) / 100;

  return { toUsd, usdRate };
}
