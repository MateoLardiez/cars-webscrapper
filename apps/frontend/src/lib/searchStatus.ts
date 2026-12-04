import type { SiteStatus } from "@cars-webscrapper/shared";

// Reason the backend stores when a search is cancelled. It saves the search as "failed"
// with this text, so the history recognizes a cancelled search by it.
export const CANCELLED_REASON = "Cancelada";

export function isCancelledSearch(search: { status: string; failureReason: string | null }): boolean {
  return search.status === "failed" && search.failureReason === CANCELLED_REASON;
}

// The detail of a search shows its failure reason only when nothing else on the page does:
// a cancelled search says so in its badge, and the site list may already show the same text
export function showsFailureReason(search: {
  status: string;
  failureReason: string | null;
  sites: Pick<SiteStatus, "site" | "status" | "reason">[];
}): boolean {
  if (search.failureReason === null || isCancelledSearch(search)) return false;
  // Same text the backend builds from the failed sites. Anything else is a different error,
  // and if that format ever changes the line is shown again rather than lost
  const fromSites = search.sites
    .filter((site) => site.status === "failed")
    .map((site) => `${site.site}: ${site.reason}`)
    .join("; ");
  return search.failureReason !== fromSites;
}

// A site cut by the user is "failed" in the data, but it is not an error to show
export function isCancelledSite(site: Pick<SiteStatus, "status" | "reason">): boolean {
  return site.status === "failed" && site.reason === CANCELLED_REASON;
}

// A done site that stopped before reading every results page: some of its cars are missing
export function isPartialSite(site: Pick<SiteStatus, "status" | "truncated">): boolean {
  return site.status === "done" && site.truncated === true;
}

export function describeDoneSite(site: Pick<SiteStatus, "status" | "carsFound" | "truncated">): string {
  const count = `${site.carsFound} autos`;
  return isPartialSite(site) ? `${count} · resultados parciales` : count;
}

// A site still searching or waiting when the user cancels would stay that way forever,
// so it is marked as cancelled. Sites already finished keep their result.
export function cancelSites(sites: SiteStatus[]): SiteStatus[] {
  return sites.map((site): SiteStatus =>
    site.status === "running" || site.status === "pending"
      ? { ...site, status: "failed", reason: CANCELLED_REASON }
      : site
  );
}
