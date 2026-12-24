import { describe, expect, it, vi } from "vitest";
import { CANCELLED_REASON, type SseEvent } from "@cars-webscrapper/shared";
import { ADAPTER_REASON, SafeError, UNKNOWN_REASON } from "../src/services/search/failureReason.js";
import type {
  DetailsResult,
  Extractor,
  ListingCard,
  ListingDetails,
  ListResult,
  SiteEntry,
  SiteFilters,
} from "../src/services/search/extractorClient.js";
import type { SearchFilters } from "../src/services/search/filters.js";
import {
  BROAD_MAX_PAGES,
  runPipeline as runSitePipeline,
  SAFETY_MAX_PAGES,
  toSiteFilters,
  type NewCar,
  type PipelineDeps,
} from "../src/services/search/pipeline.js";

// Every test reads a site whose cards are in ARS. `limits` sets the ones a slow site declares
type SiteLimits = Pick<SiteEntry, "max_pages" | "details_batch">;
const runPipeline = (url: string, filters: SearchFilters, deps: PipelineDeps, limits: SiteLimits = {}) =>
  runSitePipeline({ id: "test", start_url: url, currency: "ARS", ...limits }, filters, deps);

const BASE = "https://www.kavak.com/ar/venta";
const ARS_PER_USD = 1000;

const filters: SearchFilters = {
  minPriceUsd: null,
  maxPriceUsd: 10000,
  minKm: null,
  maxKm: 100000,
  minYear: null,
  maxYear: null,
  transmission: "manual",
  includeColors: [],
  excludeColors: ["verde"],
  brand: null,
  model: null,
};

function card(id: number, overrides: Partial<ListingCard> = {}): ListingCard {
  return {
    name: `Car ${id}`,
    brand: "Ford",
    model: "Ka",
    link: `${BASE}/${id}`,
    year: 2018,
    km: 50000,
    transmission: "Manual",
    price: 9_000_000,
    currency: "ARS",
    ...overrides,
  };
}

function listing(id: number, overrides: Partial<ListingDetails> = {}): ListingDetails {
  return {
    name: `Car ${id}`,
    brand: "Ford",
    model: "Ka",
    year: 2018,
    km: 50000,
    price_original: 9_000_000,
    currency_original: "ARS",
    transmission: "Manual",
    color: "Gris",
    characteristics: null,
    link: `${BASE}/${id}`,
    ...overrides,
  };
}

interface FakeSite {
  pages: Record<string, ListResult>;
  listings: Record<string, ListingDetails>;
}

function setup(site: FakeSite) {
  const detailCalls: string[][] = [];
  const listCalls: { url: string; filters: SiteFilters | undefined }[] = [];
  const saved: NewCar[] = [];
  const events: SseEvent[] = [];
  const extractor: Extractor = {
    async sites() {
      return { sites: [] };
    },
    async list(url, filters) {
      listCalls.push({ url, filters });
      return site.pages[url] ?? { supported: true, error: `no page ${url}` };
    },
    async details(urls): Promise<DetailsResult> {
      detailCalls.push(urls);
      return {
        supported: true,
        results: urls.map((url) => {
          const found = site.listings[url];
          return found ? { url, listing: found } : { url, error: "RuntimeError: HTTP 404", gone: true };
        }),
      };
    },
  };
  const deps = {
    extractor,
    toUsd: async (amount: number, currency: string) => (currency === "ARS" ? amount / ARS_PER_USD : amount),
    usdRate: async (currency: string) => (currency === "ARS" ? 1 / ARS_PER_USD : 1),
    saveCar: async (car: NewCar) => {
      saved.push(car);
    },
    emit: (event: SseEvent) => {
      events.push(event);
    },
  };
  return { deps, detailCalls, listCalls, saved, events };
}

function page(cards: ListingCard[], next: string | null = null): ListResult {
  return { supported: true, url_used: "x", listings: cards, next_page_url: next };
}

describe("runPipeline", () => {
  it("reports unsupported sites so the agent can take over", async () => {
    const { deps, listCalls } = setup({
      pages: { start: { supported: false, error: "No adapter" } },
      listings: {},
    });
    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "unsupported" });
    expect(listCalls.map((call) => call.url)).toEqual(["start"]);
  });

  it("finishes a site with no results as done, without opening any listing", async () => {
    const { deps, detailCalls, saved } = setup({ pages: { p1: page([]) }, listings: {} });
    expect(await runPipeline("p1", filters, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0 });
    expect(detailCalls).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("passes the filters to the site in its currency, on every page", async () => {
    const { deps, listCalls } = setup({
      pages: { p1: page([], "p2"), p2: page([]) },
      listings: {},
    });

    await runPipeline("p1", filters, deps);

    const expected: SiteFilters = {
      min_km: null,
      max_km: 100000,
      min_price: null,
      max_price: 10_000_000,
      transmission: "manual",
      brand: null,
      model: null,
    };
    expect(listCalls).toEqual([
      { url: "p1", filters: expected },
      { url: "p2", filters: expected },
    ]);
  });

  it("opens only the cards that pass the pre-filter and saves the matches", async () => {
    const cards = [
      card(1),
      card(2, { km: 150000 }), // fails on the card: never opened
      card(3, { price: 20_000_000 }), // USD 20.000 on the card: never opened
      card(4), // passes the card, but the details show it is green
      card(5, { transmission: null }), // unknown on the card: opened, manual in the details
    ];
    const { deps, detailCalls, saved } = setup({
      pages: { start: page(cards) },
      listings: {
        [`${BASE}/1`]: listing(1),
        [`${BASE}/4`]: listing(4, { color: "Verde" }),
        [`${BASE}/5`]: listing(5),
      },
    });

    const result = await runPipeline("start", filters, deps);

    expect(result).toEqual({ kind: "done", saved: 2, unreadable: 0, missingData: 0 });
    expect(detailCalls).toEqual([[`${BASE}/1`, `${BASE}/4`, `${BASE}/5`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`, `${BASE}/5`]);
    expect(saved[0]).toMatchObject({ priceOriginal: 9_000_000, currencyOriginal: "ARS", priceUsd: 9000 });
  });

  it("does not discard a card with a 'from' price for being under the minimum", async () => {
    // Card 1 shows the financed price, under the minimum, but its cash price is over it
    const { deps, detailCalls, saved } = setup({
      pages: {
        start: page([
          card(1, { price: 8_000_000, price_is_from: true }),
          card(2, { price: 20_000_000, price_is_from: true }), // over the maximum: never opened
          card(3, { price: 8_000_000 }), // a cash price under the minimum: never opened
          card(4, { price: 20_000_000 }), // a cash price over the maximum: never opened
          card(5), // a cash price in range
          card(6, { price: 8_000_000, price_is_from: true }), // the cash price is under the minimum too
        ]),
      },
      listings: {
        [`${BASE}/1`]: listing(1),
        [`${BASE}/5`]: listing(5),
        [`${BASE}/6`]: listing(6, { price_original: 8_500_000 }),
      },
    });

    await runPipeline("start", { ...filters, minPriceUsd: 8_900 }, deps);

    expect(detailCalls).toEqual([[`${BASE}/1`, `${BASE}/5`, `${BASE}/6`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`, `${BASE}/5`]);
  });

  it("saves a card that carries the whole car without opening its page", async () => {
    const { deps, detailCalls, saved } = setup({
      pages: {
        p1: page([
          card(1, { listing: listing(1) }),
          card(2, { listing: listing(2, { color: "Verde" }) }),
          card(3),
        ]),
      },
      listings: { [`${BASE}/3`]: listing(3) },
    });

    const result = await runPipeline("p1", filters, deps);

    expect(detailCalls).toEqual([[`${BASE}/3`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`, `${BASE}/3`]);
    expect(result).toEqual({ kind: "done", saved: 2, unreadable: 0, missingData: 0 });
  });

  it("does not open a card whose car another site already saved", async () => {
    const dedupeClaims = new Map([["asofix:1", Promise.resolve()]]);
    const { deps, detailCalls, saved } = setup({
      pages: {
        p1: page([card(1, { dedupe_key: "asofix:1" }), card(2, { dedupe_key: "asofix:2" })]),
      },
      listings: { [`${BASE}/1`]: listing(1), [`${BASE}/2`]: listing(2) },
    });

    const result = await runPipeline("p1", filters, { ...deps, dedupeClaims });

    expect(detailCalls).toEqual([[`${BASE}/2`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/2`]);
    expect(result).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0 });
  });

  it("checks the saved cars again before each batch of details", async () => {
    const dedupeClaims = new Map<string, Promise<void>>();
    const cards = Array.from({ length: 11 }, (_, i) => card(i + 1, { dedupe_key: `asofix:${i + 1}` }));
    const { deps, detailCalls, saved } = setup({
      pages: { p1: page(cards) },
      listings: Object.fromEntries(cards.map((_, i) => [`${BASE}/${i + 1}`, listing(i + 1)])),
    });
    const extractor = deps.extractor;
    const details = extractor.details.bind(extractor);
    // The other site saves car 11 while the first batch of details is being read
    extractor.details = async (urls) => {
      if (detailCalls.length === 0) dedupeClaims.set("asofix:11", Promise.resolve());
      return details(urls);
    };

    await runPipeline("p1", filters, { ...deps, dedupeClaims });

    expect(detailCalls.map((urls) => urls.length)).toEqual([10]);
    expect(saved).toHaveLength(10);
  });

  it("opens a card whose car another site failed to save", async () => {
    const failed = Promise.reject(new Error("database is locked"));
    failed.catch(() => {});
    const { deps, detailCalls, saved } = setup({
      pages: { p1: page([card(1, { dedupe_key: "asofix:1" })]) },
      listings: { [`${BASE}/1`]: listing(1) },
    });

    const result = await runPipeline("p1", filters, { ...deps, dedupeClaims: new Map([["asofix:1", failed]]) });

    expect(detailCalls).toEqual([[`${BASE}/1`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`]);
    expect(result).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0 });
  });

  it("does not count as unreadable a car another site saved after its first read failed", async () => {
    const dedupeClaims = new Map<string, Promise<void>>();
    const { deps, detailCalls, saved } = setup({
      pages: { p1: page([card(1, { dedupe_key: "asofix:1" })]) },
      listings: { [`${BASE}/1`]: listing(1) },
    });
    const extractor = deps.extractor;
    const details = extractor.details.bind(extractor);
    let reads = 0;
    // The first read fails, and the other site saves the car before the retry
    extractor.details = async (urls) => {
      reads += 1;
      if (reads > 1) return details(urls);
      detailCalls.push(urls);
      dedupeClaims.set("asofix:1", Promise.resolve());
      return { supported: true, results: urls.map((url) => ({ url, error: "RuntimeError: HTTP 500" })) };
    };

    const result = await runPipeline("p1", filters, { ...deps, dedupeClaims });

    expect(detailCalls).toEqual([[`${BASE}/1`]]);
    expect(saved).toEqual([]);
    expect(result).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0 });
  });

  it("reads a small amount shown in pesos as dollars, on the card and in the details", async () => {
    const { deps, detailCalls, saved } = setup({
      pages: {
        start: page([
          card(1, { price: 11_000 }), // USD 11.000, over the maximum: never opened
          card(2), // the details show USD 11.000
          card(3, { price: 9000 }),
        ]),
      },
      listings: {
        [`${BASE}/2`]: listing(2, { price_original: 11_000 }),
        [`${BASE}/3`]: listing(3, { price_original: 9000 }),
      },
    });

    await runPipeline("start", filters, deps); // up to USD 10.000

    expect(detailCalls).toEqual([[`${BASE}/2`, `${BASE}/3`]]);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ priceOriginal: 9000, currencyOriginal: "USD", priceUsd: 9000 });
  });

  it("filters a dollar card price of a site that lists its cards in pesos", async () => {
    const { deps, detailCalls, saved } = setup({
      pages: {
        start: page([
          card(1, { price: 16_500 }), // over the USD 10.000 maximum: never opened
          card(2, { price: 8500 }),
        ]),
      },
      listings: { [`${BASE}/2`]: listing(2, { price_original: 8500, currency_original: "USD" }) },
    });

    await runPipeline("start", filters, deps);

    expect(detailCalls).toEqual([[`${BASE}/2`]]);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ priceOriginal: 8500, currencyOriginal: "USD", priceUsd: 8500 });
  });

  it("reads an amount of a million or more shown in dollars as pesos", async () => {
    const shown = { price_original: 9_000_000, currency_original: "USD" };
    const { deps, detailCalls, saved } = setup({
      pages: { start: page([card(1, { currency: "USD" })]) },
      listings: { [`${BASE}/1`]: listing(1, shown) },
    });

    await runPipeline("start", filters, deps);

    expect(detailCalls).toHaveLength(1);
    expect(saved[0]).toMatchObject({ priceOriginal: 9_000_000, currencyOriginal: "ARS", priceUsd: 9000 });
  });

  it("leaves a listing without price as it came", async () => {
    const { deps, saved } = setup({
      pages: { start: page([card(1, { price: null })]) },
      listings: { [`${BASE}/1`]: listing(1, { price_original: null }) },
    });

    await runPipeline("start", { ...filters, maxPriceUsd: null }, deps);

    expect(saved[0]).toMatchObject({ priceOriginal: null, currencyOriginal: "ARS", priceUsd: null });
  });

  it("counts once a listing skipped only for a missing field", async () => {
    const unknown = listing(1, { transmission: null });
    const { deps, saved } = setup({
      pages: { start: page([card(1), card(2), card(3)]) },
      listings: {
        [`${BASE}/1`]: unknown,
        [`${BASE}/2`]: unknown, // another card of the same listing
        [`${BASE}/3`]: listing(3, { transmission: null, color: "Verde" }), // also fails a filter
      },
    });

    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 1 });
    expect(saved).toEqual([]);
  });

  it("filters and saves the palette color, not the one the site shows", async () => {
    const { deps, saved } = setup({
      pages: { start: page([card(1), card(2), card(3)]) },
      listings: {
        [`${BASE}/1`]: listing(1, { color: "Plateado" }),
        [`${BASE}/2`]: listing(2, { color: "Café" }),
        [`${BASE}/3`]: listing(3, { color: "Otro" }),
      },
    });

    await runPipeline("start", { ...filters, includeColors: ["plata", "marrón"], excludeColors: [] }, deps);

    expect(saved.map((car) => car.color)).toEqual(["plata", "marrón"]);
  });

  it("filters on every color of a two-tone car and saves the first one", async () => {
    const { deps, saved } = setup({
      pages: { start: page([card(1), card(2)]) },
      listings: {
        [`${BASE}/1`]: listing(1, { color: "Blanco, Negro" }),
        [`${BASE}/2`]: listing(2, { color: "Blanco, Verde" }),
      },
    });

    await runPipeline("start", filters, deps); // excludes "verde"

    expect(saved.map((car) => car.color)).toEqual(["blanco"]);
  });

  it("saves no color when the site color has no palette equivalent", async () => {
    const { deps, saved } = setup({
      pages: { start: page([card(1)]) },
      listings: { [`${BASE}/1`]: listing(1, { color: "Otro" }) },
    });

    await runPipeline("start", filters, deps); // excludes "verde"

    expect(saved.map((car) => car.color)).toEqual([null]);
  });

  it("opens only the cards of the wanted brand and model, and saves only matching listings", async () => {
    const cards = [
      card(1),
      card(2, { model: "Focus" }), // another model: never opened
      card(3, { brand: "Fiat", model: "Palio" }), // another brand: never opened
      card(4, { brand: null, model: null }), // unknown on the card: opened
    ];
    const { deps, detailCalls, saved } = setup({
      pages: { start: page(cards) },
      listings: {
        [`${BASE}/1`]: listing(1),
        [`${BASE}/4`]: listing(4, { model: "Focus" }), // the details show it is not a Ka
      },
    });

    const result = await runPipeline("start", { ...filters, brand: "Ford", model: "Ka" }, deps);

    expect(result).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0 });
    expect(detailCalls).toEqual([[`${BASE}/1`, `${BASE}/4`]]);
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`]);
    expect(saved[0]).toMatchObject({ model: "Ka" });
  });

  it("requests details in batches of 10", async () => {
    const cards = Array.from({ length: 23 }, (_, i) => card(i));
    const listings = Object.fromEntries(cards.map((c, i) => [c.link, listing(i)]));
    const { deps, detailCalls, saved } = setup({ pages: { start: page(cards) }, listings });

    await runPipeline("start", filters, deps);

    expect(detailCalls.map((batch) => batch.length)).toEqual([10, 10, 3]);
    expect(saved).toHaveLength(23);
  });

  it("follows next pages until the last one and skips cards already seen", async () => {
    const { deps, saved } = setup({
      pages: {
        p1: page([card(1)], "p2"),
        p2: page([card(1), card(2)], "p3"),
        p3: page([card(3)]),
      },
      listings: {
        [`${BASE}/1`]: listing(1),
        [`${BASE}/2`]: listing(2),
        [`${BASE}/3`]: listing(3),
      },
    });

    expect(await runPipeline("p1", filters, deps)).toEqual({ kind: "done", saved: 3, unreadable: 0, missingData: 0 });
    expect(saved.map((car) => car.link)).toEqual([`${BASE}/1`, `${BASE}/2`, `${BASE}/3`]);
  });

  // `count` empty pages p0, p1, ... where the last one has no next page
  const chain = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`p${i}`, page([], i + 1 < count ? `p${i + 1}` : null)])
    );

  const broad: SearchFilters = { ...filters, maxPriceUsd: null, maxKm: null };

  it.each<[string, Partial<SearchFilters>]>([
    ["brand", { brand: "Ford" }],
    ["minimum price", { minPriceUsd: 1000 }],
    ["maximum price", { maxPriceUsd: 10000 }],
    ["minimum km", { minKm: 1000 }],
    ["maximum km", { maxKm: 100000 }],
    ["minimum year", { minYear: 2015 }],
    ["maximum year", { maxYear: 2020 }],
  ])("reads every page of a search with a %s", async (_name, narrowing) => {
    const { deps, listCalls } = setup({ pages: chain(BROAD_MAX_PAGES + 5), listings: {} });

    expect(await runPipeline("p0", { ...broad, ...narrowing }, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0 });
    expect(listCalls).toHaveLength(BROAD_MAX_PAGES + 5);
  });

  it("cuts a broad search at its page limit and says the results are partial", async () => {
    // Transmission and colors do not make a search narrow
    const { deps, listCalls, events } = setup({ pages: chain(BROAD_MAX_PAGES + 5), listings: {} });

    expect(await runPipeline("p0", broad, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0, truncated: true });
    expect(listCalls).toHaveLength(BROAD_MAX_PAGES);
    expect(events).toContainEqual({
      type: "detail",
      text: `Se cortó en el límite de ${BROAD_MAX_PAGES} páginas: los resultados son parciales.`,
    });
  });

  it("is not partial when the last page is exactly at the limit", async () => {
    const { deps } = setup({ pages: chain(BROAD_MAX_PAGES), listings: {} });
    expect(await runPipeline("p0", broad, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0 });
  });

  it("cuts a narrow search at the safety limit", async () => {
    const { deps, listCalls } = setup({ pages: chain(SAFETY_MAX_PAGES + 5), listings: {} });

    expect(await runPipeline("p0", filters, deps)).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0, truncated: true });
    expect(listCalls).toHaveLength(SAFETY_MAX_PAGES);
  });

  it("cuts even a narrow search at the site's own page limit", async () => {
    const { deps, listCalls, events } = setup({ pages: chain(3), listings: {} });

    expect(await runPipeline("p0", filters, deps, { max_pages: 2 })).toEqual({ kind: "done", saved: 0, unreadable: 0, missingData: 0, truncated: true });
    expect(listCalls).toHaveLength(2);
    expect(events).toContainEqual({
      type: "detail",
      text: "Se cortó en el límite de 2 páginas: los resultados son parciales.",
    });
  });

  it("requests details in the batch size of the site", async () => {
    const cards = [card(1), card(2), card(3)];
    const listings = Object.fromEntries(cards.map((c, i) => [c.link, listing(i + 1)]));
    const { deps, detailCalls } = setup({ pages: { start: page(cards) }, listings });

    await runPipeline("start", filters, deps, { details_batch: 1 });

    expect(detailCalls.map((batch) => batch.length)).toEqual([1, 1, 1]);
  });

  it("stops when the pagination goes back to a page already read", async () => {
    const { deps, listCalls, saved, events } = setup({
      pages: { p1: page([card(1)], "p2"), p2: page([], "p1") },
      listings: { [`${BASE}/1`]: listing(1) },
    });

    expect(await runPipeline("p1", filters, deps)).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0, truncated: true });
    expect(listCalls.map((call) => call.url)).toEqual(["p1", "p2"]);
    expect(saved).toHaveLength(1);
    expect(events).toContainEqual({
      type: "detail",
      text: "Se cortó porque la página siguiente ya se había leído: los resultados son parciales.",
    });
  });

  it("saves a canonical listing once when two cards point to it", async () => {
    const canonical = listing(1);
    const { deps, saved } = setup({
      pages: { start: page([card(1), card(2)]) },
      listings: { [`${BASE}/1`]: canonical, [`${BASE}/2`]: canonical },
    });

    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0 });
    expect(saved).toHaveLength(1);
  });

  it("skips listings that no longer exist, without retrying or counting them", async () => {
    const { deps, saved, detailCalls } = setup({
      pages: { start: page([card(1), card(2)]) },
      listings: { [`${BASE}/1`]: listing(1) },
    });
    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "done", saved: 1, unreadable: 0, missingData: 0 });
    expect(saved).toHaveLength(1);
    expect(detailCalls).toHaveLength(1);
  });

  // `failures[url]`: how many reads of the url fail before it works
  function flaky(deps: ReturnType<typeof setup>["deps"], failures: Record<string, number>) {
    const original = deps.extractor.details;
    const left = { ...failures };
    const calls: string[][] = [];
    deps.extractor.details = async (urls) => {
      calls.push(urls);
      const result = await original(urls);
      if (!("results" in result)) return result;
      return {
        ...result,
        results: result.results.map((r) => {
          const remaining = left[r.url] ?? 0;
          if (remaining === 0) return r;
          left[r.url] = remaining - 1;
          return { url: r.url, error: "RuntimeError: HTTP 429" };
        }),
      };
    };
    return calls;
  }

  it("retries a listing that failed once, after the other batches of the page", async () => {
    const cards = Array.from({ length: 12 }, (_, i) => card(i));
    const listings = Object.fromEntries(cards.map((c, i) => [c.link, listing(i)]));
    const { deps, saved } = setup({ pages: { start: page(cards, "p2"), p2: page([]) }, listings });
    const calls = flaky(deps, { [`${BASE}/0`]: 1 });

    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "done", saved: 12, unreadable: 0, missingData: 0 });
    expect(calls.map((batch) => batch.length)).toEqual([10, 2, 1]);
    expect(calls[2]).toEqual([`${BASE}/0`]);
    expect(saved).toHaveLength(12);
  });

  it("counts a listing that fails again, after a single retry", async () => {
    const { deps } = setup({
      pages: { start: page([card(1), card(2)]) },
      listings: { [`${BASE}/1`]: listing(1), [`${BASE}/2`]: listing(2) },
    });
    const calls = flaky(deps, { [`${BASE}/2`]: 5 });

    expect(await runPipeline("start", filters, deps)).toEqual({ kind: "done", saved: 1, unreadable: 1, missingData: 0 });
    expect(calls).toHaveLength(2);
  });

  it("goes on to the next page when the retry request itself fails", async () => {
    const { deps } = setup({
      pages: { p1: page([card(1)], "p2"), p2: page([card(2)]) },
      listings: { [`${BASE}/1`]: listing(1), [`${BASE}/2`]: listing(2) },
    });
    flaky(deps, { [`${BASE}/1`]: 1 });
    const details = deps.extractor.details;
    let call = 0;
    deps.extractor.details = async (urls) => {
      if (++call === 2) throw new Error("timeout");
      return details(urls);
    };

    expect(await runPipeline("p1", filters, deps)).toEqual({ kind: "done", saved: 1, unreadable: 1, missingData: 0 });
  });

  it("fails the search when a car read on the retry cannot be saved", async () => {
    const { deps } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    flaky(deps, { [`${BASE}/1`]: 1 });
    deps.saveCar = async () => {
      throw new Error("database is locked");
    };

    expect(await runPipeline("start", filters, deps)).toEqual({
      kind: "failed",
      reason: UNKNOWN_REASON,
      saved: 0,
      unreadable: 0,
      missingData: 0,
    });
  });

  it("does not show a local path from a database error, and logs the original", async () => {
    const { deps } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    const original = new Error("Invalid `prisma.car.create()` invocation in /home/user/app/carRepository.ts:12");
    deps.saveCar = async () => {
      throw original;
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await runPipeline("start", filters, deps);

    expect(result).toMatchObject({ kind: "failed", reason: UNKNOWN_REASON });
    expect(log).toHaveBeenCalledWith(expect.any(String), original);
    log.mockRestore();
  });

  it("does not show the exception name or message of an adapter error", async () => {
    const { deps } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    deps.extractor.list = async () => ({ supported: true, error: "ValueError: /srv/scrapling/kavak.py line 9" });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await runPipeline("start", filters, deps);

    expect(result).toMatchObject({ kind: "failed", reason: ADAPTER_REASON });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("ValueError: /srv/scrapling/kavak.py line 9"));
    log.mockRestore();
  });

  it("does not show the adapter error of a listing in the activity feed", async () => {
    const { deps, events } = setup({
      pages: { start: page([card(1)]) },
      listings: { [`${BASE}/1`]: listing(1) },
    });
    flaky(deps, { [`${BASE}/1`]: 5 });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runPipeline("start", filters, deps);

    const texts = events.map((event) => ("text" in event ? event.text : ""));
    expect(texts).toContain(`No se pudo leer ${BASE}/1: ${ADAPTER_REASON}`);
    expect(texts.some((text) => text.includes("RuntimeError"))).toBe(false);
    log.mockRestore();
  });

  it("reports the unread listings when the site fails before they are retried", async () => {
    const { deps } = setup({ pages: { start: page([card(1)], "broken") }, listings: { [`${BASE}/1`]: listing(1) } });
    flaky(deps, { [`${BASE}/1`]: 5 });

    expect(await runPipeline("start", filters, deps)).toEqual({
      kind: "failed",
      reason: ADAPTER_REASON,
      saved: 0,
      unreadable: 1,
      missingData: 0,
    });
  });

  it("returns a failure with the count saved so far", async () => {
    const { deps } = setup({ pages: { p1: page([card(1)], "broken") }, listings: { [`${BASE}/1`]: listing(1) } });
    expect(await runPipeline("p1", filters, deps)).toEqual({
      kind: "failed",
      reason: ADAPTER_REASON,
      saved: 1,
      unreadable: 0,
      missingData: 0,
    });
  });

  it("turns a thrown error into a failure", async () => {
    const { deps } = setup({ pages: { start: page([card(1)]) }, listings: {} });
    deps.toUsd = async () => {
      throw new Error("Exchange rate request failed: HTTP 500");
    };
    expect(await runPipeline("start", filters, deps)).toEqual({
      kind: "failed",
      reason: UNKNOWN_REASON,
      saved: 0,
      unreadable: 0,
      missingData: 0,
    });
  });

  it("keeps the reason of an error that is already fit for the UI", async () => {
    const { deps } = setup({ pages: { start: page([card(1)]) }, listings: {} });
    deps.toUsd = async () => {
      throw new SafeError("El sitio tardó demasiado en responder");
    };
    expect(await runPipeline("start", filters, deps)).toMatchObject({
      kind: "failed",
      reason: "El sitio tardó demasiado en responder",
    });
  });
});

describe("runPipeline with an abort signal", () => {
  const cancelled = (saved: number) => ({ kind: "failed", reason: CANCELLED_REASON, saved, unreadable: 0, missingData: 0 });

  it("reads nothing when the signal is already aborted", async () => {
    const { deps, listCalls } = setup({ pages: { start: page([card(1)]) }, listings: {} });
    const signal = AbortSignal.abort();

    expect(await runPipeline("start", filters, { ...deps, signal })).toEqual(cancelled(0));
    expect(listCalls).toEqual([]);
  });

  it("does not start a new page, and keeps the cars already saved", async () => {
    const { deps, listCalls, saved } = setup({
      pages: { p1: page([card(1)], "p2"), p2: page([card(2)]) },
      listings: { [`${BASE}/1`]: listing(1), [`${BASE}/2`]: listing(2) },
    });
    const controller = new AbortController();
    const saveCar = async (car: NewCar) => {
      await deps.saveCar(car);
      controller.abort();
    };

    const result = await runPipeline("p1", filters, { ...deps, saveCar, signal: controller.signal });

    expect(result).toEqual(cancelled(1));
    expect(listCalls.map((call) => call.url)).toEqual(["p1"]);
    expect(saved).toHaveLength(1);
  });

  it("does not start a new batch of details", async () => {
    const cards = Array.from({ length: 15 }, (_, i) => card(i));
    const listings = Object.fromEntries(cards.map((c, i) => [c.link, listing(i)]));
    const { deps, detailCalls } = setup({ pages: { start: page(cards) }, listings });
    const controller = new AbortController();
    const saveCar = async () => controller.abort();

    const result = await runPipeline("start", filters, { ...deps, saveCar, signal: controller.signal });

    expect(result).toEqual(cancelled(10));
    expect(detailCalls).toHaveLength(1);
  });

  it("reports cancelled when the abort lands during the last batch of the last page", async () => {
    const { deps, saved } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    const controller = new AbortController();
    const saveCar = async (car: NewCar) => {
      await deps.saveCar(car);
      controller.abort();
    };

    expect(await runPipeline("start", filters, { ...deps, saveCar, signal: controller.signal })).toEqual(cancelled(1));
    expect(saved).toHaveLength(1);
  });

  it("reports a request killed by the abort as cancelled", async () => {
    const { deps } = setup({ pages: {}, listings: {} });
    const controller = new AbortController();
    deps.extractor.list = async () => {
      controller.abort();
      throw new Error("The operation was aborted");
    };

    expect(await runPipeline("start", filters, { ...deps, signal: controller.signal })).toEqual(cancelled(0));
  });

  it("reports cancelled when the abort cuts a wait for the exchange rate of the price filter", async () => {
    const { deps, saved } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    const controller = new AbortController();
    // Like the converter: the wait rejects with the abort reason
    const cutByAbort = () =>
      new Promise<number>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
      });
    const pending = runPipeline("start", filters, {
      ...deps,
      usdRate: cutByAbort,
      toUsd: cutByAbort,
      signal: controller.signal,
    });
    controller.abort(new Error("The operation was aborted"));

    expect(await pending).toEqual(cancelled(0));
    expect(saved).toHaveLength(0);
  });

  it("reports cancelled, not a missing rate, when the abort cuts the price of a listing", async () => {
    const { deps, saved } = setup({ pages: { start: page([card(1)]) }, listings: { [`${BASE}/1`]: listing(1) } });
    const controller = new AbortController();
    const toUsd = async () => {
      controller.abort();
      throw new Error("The operation was aborted");
    };
    // Without a price filter, a failed rate would only leave the price unknown
    const noPriceFilter: SearchFilters = { ...filters, minPriceUsd: null, maxPriceUsd: null };

    expect(
      await runPipeline("start", noPriceFilter, { ...deps, toUsd, signal: controller.signal }),
    ).toEqual(cancelled(0));
    expect(saved).toHaveLength(0);
  });
});

describe("runPipeline without an exchange rate", () => {
  const unavailable = "No se pudo obtener la cotización de ARS";
  const noPrice: SearchFilters = { ...filters, maxPriceUsd: null };

  // Like the real converter: only dollars convert without the API
  function setupDown(site: FakeSite) {
    const context = setup(site);
    const toUsd = vi.fn(async (amount: number, currency: string) => {
      if (currency === "USD") return amount;
      throw new SafeError(unavailable);
    });
    const usdRate = vi.fn(async (): Promise<number> => {
      throw new SafeError(unavailable);
    });
    return { ...context, deps: { ...context.deps, toUsd, usdRate } };
  }

  const threeCars: FakeSite = {
    pages: { start: page([card(1), card(2)], "p2"), p2: page([card(3, { price: 9000 })]) },
    listings: {
      [`${BASE}/1`]: listing(1),
      [`${BASE}/2`]: listing(2),
      [`${BASE}/3`]: listing(3, { price_original: 9000 }),
    },
  };

  it("saves the cars with their original price when the search has no price filter", async () => {
    const { deps, saved, events, listCalls } = setupDown(threeCars);

    const result = await runPipeline("start", noPrice, deps);

    expect(result).toEqual({ kind: "done", saved: 3, unreadable: 0, missingData: 0 });
    expect(listCalls[0]?.filters).toMatchObject({ min_price: null, max_price: null });
    expect(saved.map(({ priceOriginal, currencyOriginal, priceUsd }) => [priceOriginal, currencyOriginal, priceUsd]))
      .toEqual([
        [9_000_000, "ARS", null],
        [9_000_000, "ARS", null],
        [9000, "USD", 9000],
      ]);
    expect(deps.usdRate).not.toHaveBeenCalled();
    // One failed request and one warning, however many cars are in pesos
    expect(deps.toUsd.mock.calls.filter(([, currency]) => currency === "ARS")).toHaveLength(1);
    expect(events.filter((event) => event.type === "detail" && event.text.startsWith(unavailable))).toHaveLength(1);
  });

  it("asks for the rate again on the next batch, so a recovered API is used", async () => {
    const { deps, saved } = setupDown(threeCars);
    deps.toUsd.mockRejectedValueOnce(new SafeError(unavailable)).mockImplementation(async (amount) => amount / ARS_PER_USD);
    // The third car is in pesos and on the second page, so in another batch
    const site: Record<string, ListingDetails> = { ...threeCars.listings, [`${BASE}/3`]: listing(3) };
    deps.extractor.details = async (urls) => ({
      supported: true,
      results: urls.map((url) => ({ url, listing: site[url]! })),
    });

    await runPipeline("start", noPrice, deps);

    expect(saved.map((car) => car.priceUsd)).toEqual([null, null, 9000]);
  });

  it.each([
    ["maximum", { maxPriceUsd: 10000 }],
    ["minimum", { minPriceUsd: 5000 }],
  ])("fails the site when the search has a %s price", async (_name, range) => {
    const { deps, saved, listCalls } = setupDown(threeCars);

    const result = await runPipeline("start", { ...noPrice, ...range }, deps);

    expect(result).toEqual({ kind: "failed", reason: unavailable, saved: 0, unreadable: 0, missingData: 0 });
    expect(listCalls).toEqual([]);
    expect(saved).toEqual([]);
  });
});

describe("toSiteFilters", () => {
  const usdRate = async () => 0.000646; // 1 ARS in USD

  it("rounds the price range outwards so the site never drops a valid listing", async () => {
    const site = await toSiteFilters({ ...filters, minPriceUsd: 5000 }, "ARS", usdRate);
    expect(site.min_price).toBe(7739938); // 7739938.08 rounded down
    expect(site.max_price).toBe(15479877); // 15479876.16 rounded up
  });

  it("leaves prices out when the site currency is unknown", async () => {
    const site = await toSiteFilters(filters, null, usdRate);
    expect(site).toEqual({
      min_km: null,
      max_km: 100000,
      min_price: null,
      max_price: null,
      transmission: "manual",
      brand: null,
      model: null,
    });
  });

  it("passes the canonical brand and model to the site", async () => {
    const site = await toSiteFilters({ ...filters, brand: "Ford", model: "Ka" }, "ARS", usdRate);
    expect(site).toMatchObject({ brand: "Ford", model: "Ka" });
  });
});
