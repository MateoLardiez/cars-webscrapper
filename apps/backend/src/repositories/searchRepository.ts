import type { SiteStatus, UsageSummary } from "@cars-webscrapper/shared";
import { db } from "../lib/db.js";

export const searchRepository = {
  // `filters` is the JSON text of the SearchFilters, stored as given
  async create(query: string, sourceUrl: string, filters: string | null = null) {
    return db.search.create({
      data: {
        query,
        sourceUrl,
        filters,
        status: "running",
        createdAt: new Date().toISOString(),
        carsFound: 0,
      },
    });
  },

  // The list leaves the filters out: they are only served, parsed, with the detail
  // Newest first. `cursor` is the id of the last search of the previous page.
  // It reads one extra row to know whether another page exists.
  async findPage(limit: number, cursor: number | null) {
    const rows = await db.search.findMany({
      where: cursor === null ? {} : { id: { lt: cursor } },
      orderBy: { id: "desc" },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      searches: page.map(({ filters: _filters, ...search }) => search),
      nextCursor: rows.length > limit && last ? last.id : null,
    };
  },

  async findById(id: number) {
    return db.search.findUnique({
      where: { id },
      include: { cars: true, sites: { orderBy: { id: "asc" } } },
    });
  },

  // One row per site with an outcome, including the failed ones
  async saveSiteResults(id: number, sites: SiteStatus[]) {
    return db.siteResult.createMany({
      data: sites.map((site) => ({
        searchId: id,
        site: site.site,
        status: site.status,
        carsFound: site.carsFound,
        unreadable: site.unreadable,
        missingData: site.missingData,
        reason: site.reason,
        truncated: site.truncated ?? false,
      })),
    });
  },

  // `failureReason` lists the sites that failed in a search that still gave results
  async markDone(
    id: number,
    durationMs: number,
    usage: UsageSummary | null = null,
    failureReason: string | null = null
  ) {
    const carsFound = await db.car.count({ where: { searchId: id } });
    return db.search.update({
      where: { id },
      data: { status: "done", durationMs, carsFound, failureReason, ...usage },
    });
  },

  // A failed search still counts the cars it saved before failing
  async markFailed(
    id: number,
    reason: string,
    durationMs: number,
    usage: UsageSummary | null = null
  ) {
    const carsFound = await db.car.count({ where: { searchId: id } });
    return db.search.update({
      where: { id },
      data: { status: "failed", failureReason: reason, durationMs, carsFound, ...usage },
    });
  },

  // A cancelled search is stored as failed, but it counts the cars it saved before stopping
  async markCancelled(id: number, reason: string, durationMs: number, usage: UsageSummary | null = null) {
    const carsFound = await db.car.count({ where: { searchId: id } });
    return db.search.update({
      where: { id },
      data: { status: "failed", failureReason: reason, durationMs, carsFound, ...usage },
    });
  },

  // Fails every search still marked as running and returns how many there were.
  // `carsFound` is only written when a search closes, so it is counted here too
  async markInterrupted(reason: string) {
    const running = await db.search.findMany({
      where: { status: "running" },
      select: { id: true, _count: { select: { cars: true } } },
    });
    await db.$transaction(
      running.map(({ id, _count }) =>
        db.search.update({
          where: { id },
          data: { status: "failed", failureReason: reason, carsFound: _count.cars },
        })
      )
    );
    return running.length;
  },
};
