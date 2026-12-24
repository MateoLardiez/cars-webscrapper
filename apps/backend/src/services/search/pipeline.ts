import { CANCELLED_REASON, type SseEvent } from "@cars-webscrapper/shared";
import type { CreateCarInput } from "../../repositories/carRepository.js";
import { canonicalColor } from "./colors.js";
import { currencyByAmount, type ToUsd, type UsdRate } from "./currency.js";
import type { DetailsResult, Extractor, ListingDetails, SiteEntry, SiteFilters } from "./extractorClient.js";
import { adapterReason, failureReason } from "./failureReason.js";
import { canonicalTransmission, isCandidate, matchesFilters, onlyLacksData, type SearchFilters } from "./filters.js";

// Pages read per site. A broad search (see `isBroadSearch`) may be cut; any other
// one must bring every car, so its limit only guards against endless pagination.
// A site can set a lower page limit and smaller batches of details (see `SiteEntry`).
export const BROAD_MAX_PAGES = 50;
export const SAFETY_MAX_PAGES = 500;
export const DETAILS_BATCH = 10;

export type NewCar = Omit<CreateCarInput, "searchId">;

export type DedupeClaims = Map<string, Promise<void>>;

type DetailResult = Extract<DetailsResult, { results: unknown }>["results"][number];

export interface PipelineDeps {
  extractor: Extractor;
  toUsd: ToUsd;
  usdRate: UsdRate;
  saveCar: (car: NewCar) => Promise<void>;
  emit: (event: SseEvent) => void;
  // Save of each dedupe key claimed so far in this search (in progress or done),
  // shared by every site so the same car is saved once
  dedupeClaims?: DedupeClaims;
  // Once aborted, no new page or batch of details is requested
  signal?: AbortSignal;
}

// `unreadable`: listings whose page could not be read, so they may be missing
// `missingData`: listings skipped only because a filtered field is unknown
export type PipelineResult =
  | { kind: "unsupported" }
  // `truncated`: reading stopped while the site still offered a next page
  | { kind: "done"; saved: number; unreadable: number; missingData: number; truncated?: true }
  | { kind: "failed"; reason: string; saved: number; unreadable: number; missingData: number };

// No brand and no price, km or year range: transmission and colors do not count
function isBroadSearch(filters: SearchFilters): boolean {
  const { brand, minPriceUsd, maxPriceUsd, minKm, maxKm, minYear, maxYear } = filters;
  return [brand, minPriceUsd, maxPriceUsd, minKm, maxKm, minYear, maxYear].every((value) => value === null);
}

function hasPriceFilter({ minPriceUsd, maxPriceUsd }: SearchFilters): boolean {
  return minPriceUsd !== null || maxPriceUsd !== null;
}

async function priceInUsd(amount: number | null, toUsd: ToUsd): Promise<number | null> {
  if (amount === null) return null;
  return toUsd(amount, currencyByAmount(amount));
}

type ListingPrice = (amount: number | null) => Promise<number | null>;

// USD price of the listings of one batch. Only a price filter needs it: without one, a
// missing exchange rate leaves the price unknown instead of failing the site.
// `warned` holds the currencies already reported, once per site.
function listingPrice(filters: SearchFilters, deps: PipelineDeps, warned: Set<string>): ListingPrice {
  if (hasPriceFilter(filters)) return (amount) => priceInUsd(amount, deps.toUsd);
  // A failed rate is not cached: asking again could wait for a timeout on every car,
  // so it is asked once per batch, and the next batch picks up a recovered API
  const unavailable = new Set<string>();
  return async (amount) => {
    if (amount === null) return null;
    const currency = currencyByAmount(amount);
    if (unavailable.has(currency)) return null;
    try {
      return await deps.toUsd(amount, currency);
    } catch (err) {
      // A cancelled search is not a missing rate: the caller ends it as cancelled
      if (deps.signal?.aborted) throw err;
      unavailable.add(currency);
      if (!warned.has(currency)) {
        warned.add(currency);
        const reason = failureReason(err, `No se pudo obtener la cotización de ${currency}`);
        deps.emit({ type: "detail", text: `${reason}: los autos en ${currency} pueden quedar sin precio en USD.` });
      }
      return null;
    }
  };
}

async function saveIfMatches(
  listing: ListingDetails,
  filters: SearchFilters,
  deps: PipelineDeps,
  toPriceUsd: ListingPrice
): Promise<"saved" | "skipped" | "missing-data"> {
  const priceUsd = await toPriceUsd(listing.price_original);
  const facts = { ...listing, priceUsd };
  if (!matchesFilters(facts, filters)) return onlyLacksData(facts, filters) ? "missing-data" : "skipped";

  const key = listing.dedupe_key;
  const claims = deps.dedupeClaims;
  if (key === undefined || claims === undefined) {
    await deps.saveCar(toNewCar(listing, priceUsd));
    return "saved";
  }

  // Sites run in parallel. A site that finds the key claimed waits for that save:
  // if it worked the car is already saved, if it failed this site tries to save it.
  for (let pending = claims.get(key); pending !== undefined; pending = claims.get(key)) {
    try {
      await pending;
      return "skipped";
    } catch {
      if (claims.get(key) === pending) claims.delete(key);
    }
  }
  // No `await` between the check above and the claim below
  const save = deps.saveCar(toNewCar(listing, priceUsd));
  claims.set(key, save);
  try {
    await save;
  } catch (err) {
    if (claims.get(key) === save) claims.delete(key);
    throw err;
  }
  return "saved";
}

// Whether another site has saved the car of this key, or is saving it now. If that
// save fails the car is not saved, so this site has to read it.
async function savedElsewhere(key: string | undefined, claims: DedupeClaims | undefined): Promise<boolean> {
  const pending = key === undefined ? undefined : claims?.get(key);
  if (pending === undefined) return false;
  try {
    await pending;
    return true;
  } catch {
    return false;
  }
}

function toNewCar(listing: ListingDetails, priceUsd: number | null): NewCar {
  return {
    name: listing.name ?? listing.model ?? "Sin nombre",
    model: listing.model,
    year: listing.year,
    km: listing.km,
    priceOriginal: listing.price_original,
    currencyOriginal:
      listing.price_original === null ? listing.currency_original : currencyByAmount(listing.price_original),
    priceUsd,
    transmission: canonicalTransmission(listing.transmission),
    // The saved car only holds a palette color: the main one
    color: canonicalColor(listing.color),
    characteristics: listing.characteristics,
    link: listing.link,
  };
}

// The search filters in the site's currency. Min rounds down and max rounds up,
// so the site never drops a listing the code filter would accept.
export async function toSiteFilters(
  filters: SearchFilters,
  currency: string | null,
  usdRate: UsdRate
): Promise<SiteFilters> {
  // Without a price filter the rate is not needed, so its API being down does not matter
  const rate = currency === null || !hasPriceFilter(filters) ? null : await usdRate(currency);
  const local = (usd: number | null, round: (n: number) => number) =>
    usd === null || rate === null ? null : round(usd / rate);
  return {
    min_km: filters.minKm,
    max_km: filters.maxKm,
    min_price: local(filters.minPriceUsd, Math.floor),
    max_price: local(filters.maxPriceUsd, Math.ceil),
    transmission: filters.transmission,
    brand: filters.brand,
    model: filters.model,
  };
}

function inBatches(links: string[], size: number): string[][] {
  return Array.from({ length: Math.ceil(links.length / size) }, (_, i) => links.slice(i * size, (i + 1) * size));
}

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

// Deterministic search: list results, pre-filter the cards, open the
// candidates and save the ones that match. No LLM involved.
export async function runPipeline(
  site: SiteEntry,
  filters: SearchFilters,
  deps: PipelineDeps
): Promise<PipelineResult> {
  const seen = new Set<string>(); // card links already considered
  const savedLinks = new Set<string>();
  const unreadable = new Set<string>(); // links whose page could not be read
  const missingData = new Set<string>(); // links skipped only for unknown data
  const dedupeKeys = new Map<string, string | undefined>(); // dedupe key of each candidate link
  let saved = 0;
  let pageUrl: string | null = site.start_url;
  const readPages = new Set<string>();
  let maxPages = isBroadSearch(filters) ? BROAD_MAX_PAGES : SAFETY_MAX_PAGES;
  let batchSize = DETAILS_BATCH;
  let truncated = false;

  const done = (): PipelineResult => ({
    kind: "done",
    saved,
    unreadable: unreadable.size,
    missingData: missingData.size,
    ...(truncated ? { truncated: true as const } : {}),
  });
  const failed = (reason: string): PipelineResult => ({
    kind: "failed",
    reason,
    saved,
    unreadable: unreadable.size,
    missingData: missingData.size,
  });
  const cancelled = (): PipelineResult => failed(CANCELLED_REASON);

  const requestDetails = (links: string[]) => {
    deps.emit({ type: "request", text: `Leyendo ${counted(links.length, "publicación", "publicaciones")}` });
    return deps.extractor.details(links);
  };

  // Drops the links whose car another site has saved since the card was listed. Such a
  // link is not unreadable anymore, even if an earlier read of it failed.
  const unsavedLinks = async (links: string[]): Promise<string[]> => {
    const kept: string[] = [];
    for (const link of links) {
      if (await savedElsewhere(dedupeKeys.get(link), deps.dedupeClaims)) unreadable.delete(link);
      else kept.push(link);
    }
    return kept;
  };

  const warnedRates = new Set<string>();

  // Saves the matches of a batch. A link that could not be read stays in
  // `unreadable` until a later read of it works.
  const saveResults = async (results: DetailResult[]): Promise<void> => {
    const toPriceUsd = listingPrice(filters, deps, warnedRates);
    for (const result of results) {
      if (!("listing" in result)) {
        // A listing that no longer exists is skipped, not a failure of the search
        if (result.gone) unreadable.delete(result.url);
        else {
          unreadable.add(result.url);
          const reason = adapterReason(result.error, `Could not read ${result.url}`);
          deps.emit({ type: "detail", text: `No se pudo leer ${result.url}: ${reason}` });
        }
        continue;
      }
      unreadable.delete(result.url);
      // Two cards can point to the same canonical listing: save it once
      if (savedLinks.has(result.listing.link)) continue;
      const outcome = await saveIfMatches(result.listing, filters, deps, toPriceUsd);
      if (outcome === "saved") {
        savedLinks.add(result.listing.link);
        saved += 1;
      } else if (outcome === "missing-data") {
        missingData.add(result.listing.link);
      }
    }
  };

  // A second read of the links that failed. Best effort: if the whole request
  // fails they stay unreadable and the search goes on.
  const retry = async (links: string[]): Promise<void> => {
    for (const batch of inBatches(links, batchSize)) {
      if (deps.signal?.aborted) return;
      const pending = await unsavedLinks(batch);
      if (pending.length === 0) continue;
      let details: DetailsResult;
      try {
        details = await requestDetails(pending);
      } catch (err) {
        deps.emit({ type: "detail", text: `Falló el reintento: ${failureReason(err, "Retry failed")}` });
        continue;
      }
      if ("results" in details) await saveResults(details.results);
      else {
        const reason = adapterReason(details.error, "Retry failed");
        deps.emit({ type: "detail", text: `Falló el reintento: ${reason}` });
      }
    }
  };

  try {
    if (deps.signal?.aborted) return cancelled();
    maxPages = Math.min(maxPages, site.max_pages ?? maxPages);
    batchSize = Math.min(batchSize, site.details_batch ?? batchSize);
    const siteFilters = await toSiteFilters(filters, site.currency, deps.usdRate);

    for (let page = 1; pageUrl !== null; page++) {
      const repeated = readPages.has(pageUrl);
      if (repeated || page > maxPages) {
        const cause = repeated
          ? "porque la página siguiente ya se había leído"
          : `en el límite de ${counted(maxPages, "página", "páginas")}`;
        deps.emit({ type: "detail", text: `Se cortó ${cause}: los resultados son parciales.` });
        truncated = true;
        break;
      }
      if (deps.signal?.aborted) return cancelled();
      readPages.add(pageUrl);
      deps.emit({ type: "request", text: `Leyendo la página ${pageUrl}` });
      const list = await deps.extractor.list(pageUrl, siteFilters);
      if (!list.supported) return { kind: "unsupported" };
      if ("error" in list) return failed(adapterReason(list.error, `Could not list ${pageUrl}`));

      const candidates: string[] = []; // links whose page has to be read
      const complete: DetailResult[] = []; // candidates whose card carries the whole car
      for (const card of list.listings) {
        if (seen.has(card.link)) continue;
        seen.add(card.link);
        // Cards are only converted to filter them by price
        const priceUsd = hasPriceFilter(filters) ? await priceInUsd(card.price, deps.toUsd) : null;
        const cardFilters = card.price_is_from ? { ...filters, minPriceUsd: null } : filters;
        if (!isCandidate({ ...card, priceUsd, color: null }, cardFilters)) continue;
        if (card.listing) complete.push({ url: card.link, listing: card.listing });
        else {
          candidates.push(card.link);
          dedupeKeys.set(card.link, card.dedupe_key);
        }
      }
      deps.emit({
        type: "detail",
        text: `Página ${page}: ${counted(list.listings.length, "publicación", "publicaciones")}, ${counted(candidates.length + complete.length, "candidata", "candidatas")}.`,
      });
      await saveResults(complete);

      for (const batch of inBatches(candidates, batchSize)) {
        if (deps.signal?.aborted) return cancelled();
        const pending = await unsavedLinks(batch);
        if (pending.length === 0) continue;
        const details = await requestDetails(pending);
        if (!details.supported) return { kind: "unsupported" };
        if ("error" in details) return failed(adapterReason(details.error, "Could not read the details"));
        await saveResults(details.results);
      }
      await retry(candidates.filter((link) => unreadable.has(link)));
      pageUrl = list.next_page_url;
    }
  } catch (err) {
    // The abort kills the request in progress, which then throws
    if (deps.signal?.aborted) return cancelled();
    return failed(failureReason(err, `Search of ${site.start_url} failed`));
  }
  // An abort during the last batch or retry of the last page has no later check to stop it
  if (deps.signal?.aborted) return cancelled();
  return done();
}
