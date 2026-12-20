import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SseEvent } from "@cars-webscrapper/shared";
import { ADAPTER_REASON, UNKNOWN_REASON } from "../src/services/search/failureReason.js";
import type {
  DetailsResult,
  Extractor,
  ListingCard,
  ListingDetails,
  ListResult,
  SiteEntry,
} from "../src/services/search/extractorClient.js";
import { CANCELLED_REASON, type SearchFilters } from "@cars-webscrapper/shared";
import { searchSites, summarizeOutcomes, type SavedCar, type SiteOutcome } from "../src/services/search/searchSites.js";

const filters: SearchFilters = {
  minPriceUsd: null,
  maxPriceUsd: null,
  minKm: null,
  maxKm: null,
  minYear: null,
  maxYear: null,
  transmission: null,
  includeColors: [],
  excludeColors: [],
  brand: null,
  model: null,
};

const SITES: SiteEntry[] = [
  { id: "alpha", start_url: "https://alpha.test/start", currency: "USD" },
  { id: "beta", start_url: "https://beta.test/start", currency: "USD" },
];

function card(host: string, id: number): ListingCard {
  return {
    name: `Car ${id}`,
    brand: "Ford",
    model: "Ka",
    link: `https://${host}/car/${id}`,
    year: 2018,
    km: 1000,
    transmission: "Manual",
    price: 5000,
    currency: "USD",
  };
}

function listing(host: string, id: number): ListingDetails {
  return {
    name: `Car ${id}`,
    brand: "Ford",
    model: "Ka",
    year: 2018,
    km: 1000,
    price_original: 5000,
    currency_original: "USD",
    transmission: "Manual",
    color: "Gris",
    characteristics: null,
    link: `https://${host}/car/${id}`,
  };
}

interface Options {
  sites?: SiteEntry[];
  // hosts whose requests throw
  broken?: string[];
  // hosts that answer with a list error
  failingList?: string[];
  // dedupe key of each listing, none when it returns undefined
  dedupeKey?: (host: string, id: number) => string | undefined;
  // hosts whose saveCar throws, after waiting saveDelayMs
  failingSave?: string[];
  saveDelayMs?: number;
}

function setup(options: Options = {}) {
  const saved: SavedCar[] = [];
  const events: SseEvent[] = [];
  const host = (url: string) => new URL(url).host;
  let running = 0;
  let maxRunning = 0;

  const extractor: Extractor = {
    async sites() {
      return { sites: options.sites ?? SITES };
    },
    async site(url) {
      if (options.broken?.includes(host(url))) throw new Error("spawn python ENOENT");
      return { supported: true, currency: "USD" };
    },
    async list(url): Promise<ListResult> {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (options.failingList?.includes(host(url))) return { supported: true, error: "HTTP 500" };
      return { supported: true, url_used: url, listings: [card(host(url), 1), card(host(url), 2)], next_page_url: null };
    },
    async details(urls): Promise<DetailsResult> {
      return {
        supported: true,
        results: urls.map((url) => {
          const id = Number(url.split("/").pop());
          const key = options.dedupeKey?.(host(url), id);
          const details = listing(host(url), id);
          return { url, listing: key === undefined ? details : { ...details, dedupe_key: key } };
        }),
      };
    },
  };

  const deps = {
    extractor,
    toUsd: async (amount: number) => amount,
    usdRate: async () => 1,
    saveCar: async (car: SavedCar) => {
      if (options.failingSave?.includes(host(car.link))) {
        await new Promise((resolve) => setTimeout(resolve, options.saveDelayMs ?? 0));
        throw new Error("database is locked");
      }
      saved.push(car);
    },
    emit: (event: SseEvent) => {
      events.push(event);
    },
  };
  return { deps, saved, events, maxRunning: () => maxRunning };
}

const statusEvents = (events: SseEvent[]) =>
  events.filter((e): e is Extract<SseEvent, { type: "site_status" }> => e.type === "site_status");

describe("searchSites", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("searches every site and saves each car with its site", async () => {
    const { deps, saved } = setup();

    const outcomes = await searchSites(filters, deps);

    expect(outcomes).toEqual([
      { site: "alpha", status: "done", carsFound: 2, unreadable: 0, missingData: 0, reason: null },
      { site: "beta", status: "done", carsFound: 2, unreadable: 0, missingData: 0, reason: null },
    ]);
    expect(saved.map((car) => [car.site, car.link]).sort()).toEqual([
      ["alpha", "https://alpha.test/car/1"],
      ["alpha", "https://alpha.test/car/2"],
      ["beta", "https://beta.test/car/1"],
      ["beta", "https://beta.test/car/2"],
    ]);
  });

  it("keeps the results of the other sites when one site fails", async () => {
    const { deps, saved, events } = setup({ broken: ["alpha.test"] });

    const outcomes = await searchSites(filters, deps);

    expect(outcomes).toEqual([
      { site: "alpha", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: UNKNOWN_REASON },
      { site: "beta", status: "done", carsFound: 2, unreadable: 0, missingData: 0, reason: null },
    ]);
    expect(saved.every((car) => car.site === "beta")).toBe(true);
    expect(saved).toHaveLength(2);
    expect(statusEvents(events)).toContainEqual({
      type: "site_status",
      site: "alpha",
      status: "failed",
      carsFound: 0,
      unreadable: 0, missingData: 0,
      reason: UNKNOWN_REASON,
    });
    expect(console.error).toHaveBeenCalledWith(expect.any(String), new Error("spawn python ENOENT"));
  });

  it("reports a site that answers with an error, as failed", async () => {
    const { deps } = setup({ failingList: ["beta.test"] });
    const outcomes = await searchSites(filters, deps);
    expect(outcomes[1]).toEqual({ site: "beta", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: ADAPTER_REASON });
  });

  it("reports in the site status how many listings could not be read", async () => {
    const { deps, events } = setup();
    const original = deps.extractor.details;
    deps.extractor.details = async (urls) => {
      const result = await original(urls);
      if (!("results" in result)) return result;
      return {
        ...result,
        results: result.results.map((r) =>
          r.url === "https://beta.test/car/2" ? { url: r.url, error: "RuntimeError: HTTP 500" } : r
        ),
      };
    };

    const outcomes = await searchSites(filters, deps);

    const expected = { site: "beta", status: "done", carsFound: 1, unreadable: 1, missingData: 0, reason: null };
    expect(outcomes[1]).toEqual(expected);
    expect(statusEvents(events)).toContainEqual({ type: "site_status", ...expected });
    expect(events).toContainEqual({
      type: "detail",
      text: "[beta] 1 auto guardado, 1 publicación no se pudo leer.",
    });
  });

  it("emits a running and a final status for every site", async () => {
    const { deps, events } = setup();
    await searchSites(filters, deps);
    const statuses = statusEvents(events).map((e) => `${e.site}:${e.status}`);
    expect(statuses).toEqual(expect.arrayContaining(["alpha:running", "beta:running", "alpha:done", "beta:done"]));
  });

  it("marks every site as pending before any site starts running", async () => {
    const { deps, events } = setup();
    await searchSites(filters, deps);
    const statuses = statusEvents(events).map((e) => `${e.site}:${e.status}`);
    const firstRunning = statuses.findIndex((s) => s.endsWith(":running"));
    expect(statuses.slice(0, firstRunning)).toEqual(["alpha:pending", "beta:pending"]);
  });

  it("starts each site from its own URL and tags the activity with the site", async () => {
    const { deps, events } = setup();
    await searchSites(filters, deps);
    const requests = events.flatMap((e) => (e.type === "request" ? [e.text] : []));
    expect(requests).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\[alpha\] Leyendo la página .*alpha\.test\/start/),
        expect.stringMatching(/^\[beta\] Leyendo la página .*beta\.test\/start/),
      ])
    );
    expect(events.some((e) => e.type === "detail" && e.text.startsWith("[alpha]"))).toBe(true);
  });

  it("runs the sites in parallel, but no more than the limit at once", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `s${i}`,
      start_url: `https://s${i}.test/start`,
      currency: "USD",
    }));
    const { deps, maxRunning } = setup({ sites: many });
    await searchSites(filters, deps);
    expect(maxRunning()).toBeGreaterThan(1);
    expect(maxRunning()).toBeLessThanOrEqual(3);
  });

  it("reports a site cut by the page limit as partial", async () => {
    const { deps, events } = setup();
    const original = deps.extractor.list;
    // alpha never runs out of pages
    deps.extractor.list = async (url) => {
      if (!url.includes("alpha.test")) return original(url);
      return { supported: true, url_used: url, listings: [], next_page_url: `${url}/next` };
    };

    const outcomes = await searchSites(filters, deps);

    const partial = { site: "alpha", status: "done", carsFound: 0, unreadable: 0, missingData: 0, reason: null, truncated: true };
    expect(outcomes[0]).toEqual(partial);
    expect(statusEvents(events)).toContainEqual({ type: "site_status", ...partial });
    expect(outcomes[1]).not.toHaveProperty("truncated");
  });

  it("throws when the list of sites cannot be read", async () => {
    const { deps } = setup();
    deps.extractor.sites = async () => {
      throw new Error("cars_cli crashed");
    };
    await expect(searchSites(filters, deps)).rejects.toThrow("cars_cli crashed");
  });

  it("keeps the cars a site saved before it failed", async () => {
    const { deps, saved } = setup();
    const original = deps.extractor.details;
    deps.extractor.details = async (urls) => {
      const first = urls[0] ?? "";
      if (first.includes("beta.test")) return { supported: true, error: "browser crashed" };
      return original(urls);
    };
    const outcomes = await searchSites(filters, deps);
    expect(outcomes[1]).toMatchObject({ site: "beta", status: "failed", reason: ADAPTER_REASON });
    expect(saved.filter((car) => car.site === "alpha")).toHaveLength(2);
  });

  it("saves a car listed by two sites with the same dedupe key only once", async () => {
    // Car 1 is the same car on both sites; car 2 is a different car on each
    const { deps, saved } = setup({ dedupeKey: (host, id) => (id === 1 ? "shared:1" : `${host}:${id}`) });

    const outcomes = await searchSites(filters, deps);

    expect(saved.filter((car) => car.link.endsWith("/car/1"))).toHaveLength(1);
    expect(saved).toHaveLength(3);
    // Each site counts only the cars it saved
    expect(outcomes.map((o) => o.carsFound).sort()).toEqual([1, 2]);
    expect(outcomes.reduce((sum, o) => sum + o.carsFound, 0)).toBe(saved.length);
  });

  it("saves every car without a dedupe key, as before", async () => {
    const { deps, saved } = setup({ dedupeKey: () => undefined });
    const outcomes = await searchSites(filters, deps);
    expect(saved).toHaveLength(4);
    expect(outcomes.map((o) => o.carsFound)).toEqual([2, 2]);
  });

  it("lets another site save a shared car when the first site could not save it", async () => {
    const { deps, saved } = setup({ dedupeKey: (_host, id) => `shared:${id}`, failingSave: ["alpha.test"] });

    const outcomes = await searchSites(filters, deps);

    expect(outcomes[0]).toMatchObject({ site: "alpha", status: "failed", carsFound: 0 });
    expect(outcomes[1]).toEqual({ site: "beta", status: "done", carsFound: 2, unreadable: 0, missingData: 0, reason: null });
    expect(saved.map((car) => car.link).sort()).toEqual(["https://beta.test/car/1", "https://beta.test/car/2"]);
  });

  it("saves a shared car on another site when the site saving it fails mid-save", async () => {
    // alpha's save is still running when beta reaches the same key
    const { deps, saved } = setup({
      dedupeKey: (_host, id) => `shared:${id}`,
      failingSave: ["alpha.test"],
      saveDelayMs: 30,
    });

    const outcomes = await searchSites(filters, deps);

    expect(outcomes[0]).toMatchObject({ site: "alpha", status: "failed", carsFound: 0 });
    expect(outcomes[1]).toEqual({ site: "beta", status: "done", carsFound: 2, unreadable: 0, missingData: 0, reason: null });
    expect(saved.map((car) => car.link).sort()).toEqual(["https://beta.test/car/1", "https://beta.test/car/2"]);
  });

  it("does not share dedupe keys between searches", async () => {
    const { deps, saved } = setup({ dedupeKey: (_host, id) => `shared:${id}` });
    await searchSites(filters, deps);
    await searchSites(filters, deps);
    expect(saved).toHaveLength(4);
  });
});

describe("searchSites with an abort signal", () => {
  it("starts no site when the signal is already aborted", async () => {
    const { deps, saved, events } = setup();

    const outcomes = await searchSites(filters, { ...deps, signal: AbortSignal.abort() });

    expect(outcomes).toEqual([
      { site: "alpha", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: CANCELLED_REASON },
      { site: "beta", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: CANCELLED_REASON },
    ]);
    expect(saved).toEqual([]);
    expect(events).toEqual([]);
  });

  it("stops the running sites and starts no pending one", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: `s${i}`,
      start_url: `https://s${i}.test/start`,
      currency: "USD",
    }));
    const { deps, saved, events } = setup({ sites: many });
    const controller = new AbortController();
    const list = deps.extractor.list;
    deps.extractor.list = async (url) => {
      const result = await list(url);
      controller.abort();
      return result;
    };

    const outcomes = await searchSites(filters, { ...deps, signal: controller.signal });

    expect(outcomes).toHaveLength(5);
    expect(outcomes.every((o) => o.reason === CANCELLED_REASON)).toBe(true);
    expect(statusEvents(events).filter((e) => e.status === "running")).toHaveLength(3);
    expect(saved).toEqual([]);
  });
});

describe("summarizeOutcomes", () => {
  const done = (site: string, carsFound: number): SiteOutcome => ({
    site,
    status: "done",
    carsFound,
    unreadable: 0, missingData: 0,
    reason: null,
  });
  const failed = (site: string, reason: string, carsFound = 0): SiteOutcome => ({
    site,
    status: "failed",
    carsFound,
    unreadable: 0, missingData: 0,
    reason,
  });

  it("is done without a failure reason when every site worked", () => {
    expect(summarizeOutcomes([done("a", 2), done("b", 0)])).toEqual({ status: "done", failureReason: null });
  });

  it("is done, with the failed sites listed, when at least one site worked", () => {
    expect(summarizeOutcomes([failed("a", "HTTP 500"), done("b", 3)])).toEqual({
      status: "done",
      failureReason: "a: HTTP 500",
    });
  });

  it("is failed when every site failed and nothing was saved", () => {
    expect(summarizeOutcomes([failed("a", "HTTP 500"), failed("b", "timeout")])).toEqual({
      status: "failed",
      failureReason: "a: HTTP 500; b: timeout",
    });
  });

  it("is done when every site failed but some cars were saved first", () => {
    expect(summarizeOutcomes([failed("a", "HTTP 500", 4)]).status).toBe("done");
  });

  it("is failed when there are no sites to search", () => {
    expect(summarizeOutcomes([])).toEqual({ status: "failed", failureReason: "No hay sitios disponibles" });
  });
});
