import { z } from "zod";

const RatesSchema = z.object({ rates: z.record(z.string(), z.number()) });

export type ToUsd = (amount: number, currency: string) => Promise<number>;
// USD for one unit of `currency`
export type UsdRate = (currency: string) => Promise<number>;

export interface UsdConverter {
  toUsd: ToUsd;
  usdRate: UsdRate;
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
}

export function createUsdConverter(options: UsdConverterOptions = {}): UsdConverter {
  const {
    fetchFn = fetch,
    now = Date.now,
    cache = sharedCache,
    timeoutMs = REQUEST_TIMEOUT_MS,
    ttlMs = RATE_TTL_MS,
  } = options;

  const fetchRate = async (currency: string): Promise<number> => {
    try {
      const res = await fetchFn(`https://api.exchangerate-api.com/v4/latest/${currency}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rate = RatesSchema.parse(await res.json()).rates["USD"];
      if (rate === undefined) throw new Error(`no USD rate in the response`);
      return rate;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Exchange rate for ${currency} failed: ${reason}`);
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

  const usdRate: UsdRate = async (currency) => {
    const code = currency.toUpperCase();
    if (code === "USD") return 1;
    const cached = cache.rates.get(code);
    if (cached !== undefined && now() - cached.fetchedAt < ttlMs) return cached.rate;
    return refreshRate(code);
  };

  const toUsd: ToUsd = async (amount, currency) =>
    Math.round(amount * (await usdRate(currency)) * 100) / 100;

  return { toUsd, usdRate };
}
