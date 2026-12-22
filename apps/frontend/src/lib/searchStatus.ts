import { CANCELLED_REASON, siteName, type SiteStatus } from "@cars-webscrapper/shared";
import { counted } from "./counted";

// The text of an activity line, with the name of its site in front when the event has one
export function describeActivity(event: { text: string; site?: string }): string {
  return event.site ? `${siteName(event.site)} · ${event.text}` : event.text;
}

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

// The count of a search is only saved when it closes, so a running one has nothing to show yet
export function describeHistoryCarCount(search: { status: string; carsFound: number }): string {
  return search.status === "running" ? "—" : String(search.carsFound);
}

// A site cut by the user is "failed" in the data, but it is not an error to show
export function isCancelledSite(site: Pick<SiteStatus, "status" | "reason">): boolean {
  return site.status === "failed" && site.reason === CANCELLED_REASON;
}

// A done site that stopped before reading every results page: some of its cars are missing
export function isPartialSite(site: Pick<SiteStatus, "status" | "truncated">): boolean {
  return site.status === "done" && site.truncated === true;
}

function couldNotBeRead(count: number): string {
  return count === 1 ? "no se pudo leer" : "no se pudieron leer";
}

// Cars skipped for unknown data, to append to the text of a site. Empty if none.
function describeMissingData(count: number): string {
  if (count === 0) return "";
  return ` · ${count} ${count === 1 ? "descartado" : "descartados"} por falta de datos`;
}

export function describeDoneSite(
  site: Pick<SiteStatus, "status" | "carsFound" | "unreadable" | "missingData" | "truncated">
): string {
  const found = counted(site.carsFound, "auto", "autos");
  const read = site.unreadable > 0 ? `${found}, ${site.unreadable} ${couldNotBeRead(site.unreadable)}` : found;
  const count = `${read}${describeMissingData(site.missingData)}`;
  return isPartialSite(site) ? `${count} · resultados parciales: se cortó antes de leer todas las páginas` : count;
}

// What a failed or cancelled site left behind, to append after its reason. Empty if nothing.
export function describeFailureDetail(
  site: Pick<SiteStatus, "status" | "reason" | "carsFound" | "unreadable" | "missingData">
): string {
  return `${describeSavedAndUnreadable(site)}${describeMissingData(site.missingData)}`;
}

function describeSavedAndUnreadable(
  site: Pick<SiteStatus, "status" | "reason" | "carsFound" | "unreadable">
): string {
  const cancelled = isCancelledSite(site);
  // A cancelled site only needs the detail when some car could not be read
  // The participle agrees with the count too: "1 auto guardado antes del error"
  const savedBeforeError = `${counted(site.carsFound, "auto guardado", "autos guardados")} antes del error`;
  if (site.unreadable === 0) {
    return cancelled || site.carsFound === 0 ? "" : ` (${savedBeforeError})`;
  }
  // With no saved cars the unreadable count stands alone, so it has to name what it counts
  if (site.carsFound === 0) {
    return ` (${counted(site.unreadable, "auto", "autos")} ${couldNotBeRead(site.unreadable)})`;
  }
  const saved = cancelled ? counted(site.carsFound, "auto", "autos") : savedBeforeError;
  return ` (${saved}, ${site.unreadable} ${couldNotBeRead(site.unreadable)})`;
}

// A site still searching or waiting when the stream stops would stay that way forever,
// so it is marked as failed. Sites already finished keep their result.
export function failUnfinishedSites(sites: SiteStatus[], reason: string): SiteStatus[] {
  return sites.map((site): SiteStatus =>
    site.status === "running" || site.status === "pending" ? { ...site, status: "failed", reason } : site
  );
}

export function cancelSites(sites: SiteStatus[]): SiteStatus[] {
  return failUnfinishedSites(sites, CANCELLED_REASON);
}
