import type { SiteStatus } from "@cars-webscrapper/shared";

// Reason the backend stores when a search is cancelled. It saves the search as "failed"
// with this text, so the history recognizes a cancelled search by it.
export const CANCELLED_REASON = "Cancelada";

export function isCancelledSearch(search: { status: string; failureReason: string | null }): boolean {
  return search.status === "failed" && search.failureReason === CANCELLED_REASON;
}

// The detail of a search shows its failure reason only when nothing else on the page does:
// a cancelled search says so in its badge, and a failed site explains itself in the site list
export function showsFailureReason(search: {
  status: string;
  failureReason: string | null;
  sites: Pick<SiteStatus, "status">[];
}): boolean {
  if (search.failureReason === null || isCancelledSearch(search)) return false;
  return !search.sites.some((site) => site.status === "failed");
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
