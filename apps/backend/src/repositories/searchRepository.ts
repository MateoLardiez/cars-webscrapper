import type { UsageSummary } from "@cars-webscrapper/shared";
import { db } from "../lib/db.js";

export const searchRepository = {
  async create(query: string, sourceUrl: string) {
    return db.search.create({
      data: {
        query,
        sourceUrl,
        status: "running",
        createdAt: new Date().toISOString(),
        carsFound: 0,
      },
    });
  },

  async findAll() {
    return db.search.findMany({ orderBy: { id: "desc" } });
  },

  async findById(id: number) {
    return db.search.findUnique({ where: { id }, include: { cars: true } });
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

  async markFailed(
    id: number,
    reason: string,
    durationMs: number,
    usage: UsageSummary | null = null
  ) {
    return db.search.update({
      where: { id },
      data: { status: "failed", failureReason: reason, durationMs, ...usage },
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

  async markTimeout(id: number, durationMs: number) {
    return db.search.update({
      where: { id },
      data: { status: "timeout", durationMs },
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
