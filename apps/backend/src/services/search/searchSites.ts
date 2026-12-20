import { CANCELLED_REASON, type SearchFilters, type SiteStatus, type SseEvent } from "@cars-webscrapper/shared";
import type { Extractor, SiteEntry } from "./extractorClient.js";
import type { ToUsd, UsdRate } from "./currency.js";
import { failureReason } from "./failureReason.js";
import { runPipeline, type NewCar } from "./pipeline.js";

// Sites read at the same time. Inside a site, results pages and batches of details go
// one after another. Within a batch, an adapter may read up to `DETAILS_CONCURRENCY`
// links at once, only if the site's robots.txt asks for no `Crawl-delay`.
export const MAX_PARALLEL_SITES = 3;

export type SavedCar = NewCar & { site: string };

export interface SearchSitesDeps {
  extractor: Extractor;
  toUsd: ToUsd;
  usdRate: UsdRate;
  saveCar: (car: SavedCar) => Promise<void>;
  emit: (event: SseEvent) => void;
  signal?: AbortSignal;
}

export type SiteOutcome = SiteStatus & { status: "done" | "failed" };

// Activity events say which site they come from
function tagged(site: string, emit: (event: SseEvent) => void): (event: SseEvent) => void {
  return (event) => {
    if (event.type === "detail" || event.type === "request") emit({ ...event, text: `[${site}] ${event.text}` });
    else emit(event);
  };
}

async function searchSite(
  site: SiteEntry,
  filters: SearchFilters,
  deps: SearchSitesDeps,
  dedupeClaims: Map<string, Promise<void>>
): Promise<SiteOutcome> {
  const emitStatus = (status: SiteStatus) => deps.emit({ type: "site_status", ...status });
  // A site still waiting for its turn when the search is cancelled never starts
  if (deps.signal?.aborted) return { site: site.id, status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: CANCELLED_REASON };
  emitStatus({ site: site.id, status: "running", carsFound: 0, unreadable: 0, missingData: 0, reason: null });

  let outcome: SiteOutcome;
  try {
    const result = await runPipeline(site.start_url, filters, {
      ...deps,
      saveCar: (car) => deps.saveCar({ ...car, site: site.id }),
      emit: tagged(site.id, deps.emit),
      dedupeClaims,
    });
    if (result.kind === "done") {
      const { saved, unreadable, missingData } = result;
      outcome = { site: site.id, status: "done", carsFound: saved, unreadable, missingData, reason: null };
      if (result.truncated) outcome.truncated = true;
    } else if (result.kind === "unsupported") {
      const reason = "No hay un lector para este sitio";
      outcome = { site: site.id, status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason };
    } else {
      // The cars saved before a failure stay saved
      outcome = {
        site: site.id,
        status: result.kind,
        carsFound: result.saved,
        unreadable: result.unreadable,
        missingData: result.missingData,
        reason: result.kind === "failed" ? result.reason : null,
      };
    }
  } catch (err) {
    const reason = failureReason(err, `Search of ${site.id} failed`);
    outcome = { site: site.id, status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason };
  }
  if (outcome.unreadable > 0) {
    // In the activity feed too, so the number reaches the user next to the car count
    const cars = outcome.carsFound === 1 ? "1 auto guardado" : `${outcome.carsFound} autos guardados`;
    const unread =
      outcome.unreadable === 1
        ? "1 publicación no se pudo leer"
        : `${outcome.unreadable} publicaciones no se pudieron leer`;
    tagged(site.id, deps.emit)({ type: "detail", text: `${cars}, ${unread}.` });
  }
  emitStatus(outcome);
  return outcome;
}

// Runs the code pipeline on every site with an adapter. A site that fails does not
// stop the others: its failure is reported in its outcome and as a `site_status` event.
export async function searchSites(filters: SearchFilters, deps: SearchSitesDeps): Promise<SiteOutcome[]> {
  const { sites } = await deps.extractor.sites();
  const outcomes: SiteOutcome[] = new Array<SiteOutcome>(sites.length);
  // The same car can be listed by several sites: it is saved once per search
  const dedupeClaims = new Map<string, Promise<void>>();

  // Every site is listed as pending before any worker starts, so the user sees how many are left.
  // Not on an already cancelled search: no site is going to start.
  if (!deps.signal?.aborted) {
    for (const site of sites) {
      deps.emit({ type: "site_status", site: site.id, status: "pending", carsFound: 0, unreadable: 0, missingData: 0, reason: null });
    }
  }

  let next = 0;
  const worker = async () => {
    while (next < sites.length) {
      const index = next++;
      const site = sites[index];
      if (site) outcomes[index] = await searchSite(site, filters, deps, dedupeClaims);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_SITES, sites.length) }, worker));
  return outcomes;
}

// A search is failed only when no site gave anything. Failed sites are listed either way.
export function summarizeOutcomes(outcomes: SiteOutcome[]): { status: "done" | "failed"; failureReason: string | null } {
  if (outcomes.length === 0) return { status: "failed", failureReason: "No hay sitios disponibles" };
  const failures = outcomes.filter((outcome) => outcome.status === "failed");
  const failureReason = failures.length === 0 ? null : failures.map((o) => `${o.site}: ${o.reason}`).join("; ");
  const worked = outcomes.some((outcome) => outcome.status === "done" || outcome.carsFound > 0);
  return { status: worked ? "done" : "failed", failureReason };
}
