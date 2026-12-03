import type { SiteStatus } from "@cars-webscrapper/shared";

// Reason the backend stores when a search is cancelled. It saves the search as "failed"
// with this text, so the history recognizes a cancelled search by it.
export const CANCELLED_REASON = "Cancelada";

export function isCancelledSearch(search: { status: string; failureReason: string | null }): boolean {
  return search.status === "failed" && search.failureReason === CANCELLED_REASON;
}

// A site cut by the user is "failed" in the data, but it is not an error to show
export function isCancelledSite(site: Pick<SiteStatus, "status" | "reason">): boolean {
  return site.status === "failed" && site.reason === CANCELLED_REASON;
}

// A site still searching when the user cancels would stay on "Buscando…" forever,
// so it is marked as cancelled. Sites already finished keep their result.
export function cancelSites(sites: SiteStatus[]): SiteStatus[] {
  return sites.map((site): SiteStatus =>
    site.status === "running" ? { ...site, status: "failed", reason: CANCELLED_REASON } : site
  );
}
