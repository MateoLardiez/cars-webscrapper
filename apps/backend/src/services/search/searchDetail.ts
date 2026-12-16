import type { SearchDetail, SearchFilters, SiteStatus } from "@cars-webscrapper/shared";

// A site row as the database returns it. `status` is a plain string there.
export interface StoredSiteResult {
  site: string;
  status: string;
  carsFound: number;
  unreadable: number;
  missingData: number;
  reason: string | null;
  truncated: boolean;
}

function toSiteStatus(row: StoredSiteResult): SiteStatus {
  const status: SiteStatus = {
    site: row.site,
    // Only "done" and "failed" are ever stored (see SiteOutcome)
    status: row.status as SiteStatus["status"],
    carsFound: row.carsFound,
    unreadable: row.unreadable,
    missingData: row.missingData,
    reason: row.reason,
  };
  if (row.truncated) status.truncated = true;
  return status;
}

// Turns the stored row into the API shape: filters parsed from JSON, sites as SiteStatus.
// Rows saved before the filters were stored have `filters: null` and no sites.
export function toSearchDetail<T extends { filters: string | null; sites: StoredSiteResult[] }>(
  row: T
): Omit<T, "filters" | "sites"> & Pick<SearchDetail, "filters" | "sites"> {
  const { filters, sites, ...rest } = row;
  return {
    ...rest,
    filters: filters === null ? null : (JSON.parse(filters) as SearchFilters),
    sites: sites.map(toSiteStatus),
  };
}
