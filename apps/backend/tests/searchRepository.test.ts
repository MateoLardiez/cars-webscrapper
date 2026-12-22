import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/lib/db.js";
import { searchRepository } from "../src/repositories/searchRepository.js";

// A throwaway SQLite file, so the test never touches the development database.
// vi.hoisted runs before the mock below, so both can share the directory.
const { testDir } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return { testDir: mkdtempSync(join(tmpdir(), "search-repository-")) };
});

vi.mock("../src/lib/db.js", async () => {
  const { PrismaClient } = await import("../src/generated/prisma/index.js");
  const { join } = await import("node:path");
  return {
    // One connection, so the migration statements always run in order on the same one
    db: new PrismaClient({ datasourceUrl: `file:${join(testDir, "test.db")}?connection_limit=1` }),
  };
});

const migrationsDir = fileURLToPath(new URL("../prisma/migrations", import.meta.url));

async function applyMigrations() {
  const names = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const sql = readFileSync(join(migrationsDir, name, "migration.sql"), "utf8");
    // Prisma runs one statement per call
    for (const statement of sql.split(";")) {
      if (statement.replace(/--.*$/gm, "").trim()) await db.$executeRawUnsafe(statement);
    }
  }
}

async function saveCar(searchId: number, link: string) {
  await db.car.create({
    data: { searchId, link, name: "Ford Ka", savedAt: new Date().toISOString() },
  });
}

beforeAll(applyMigrations);

beforeEach(async () => {
  await db.search.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
  rmSync(testDir, { recursive: true, force: true });
});

describe("searchRepository filters and site results", () => {
  it("returns the stored filters and one row per site with the detail", async () => {
    const search = await searchRepository.create("with filters", "", '{"brand":"Ford"}');
    await searchRepository.saveSiteResults(search.id, [
      { site: "alpha", status: "done", carsFound: 2, unreadable: 1, missingData: 3, reason: null, truncated: true },
      { site: "beta", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: "boom" },
    ]);

    const detail = await searchRepository.findById(search.id);

    expect(detail?.filters).toBe('{"brand":"Ford"}');
    expect(detail?.sites).toMatchObject([
      { site: "alpha", status: "done", carsFound: 2, unreadable: 1, missingData: 3, reason: null, truncated: true },
      { site: "beta", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: "boom", truncated: false },
    ]);
  });

  it("loads a search saved without filters or site results", async () => {
    const search = await searchRepository.create("old", "");

    expect(await searchRepository.findById(search.id)).toMatchObject({ filters: null, sites: [] });
  });

  it("leaves the filters out of the list", async () => {
    await searchRepository.create("with filters", "", "{}");

    const { searches } = await searchRepository.findPage(50, null);

    expect(searches[0]).not.toHaveProperty("filters");
  });
});

describe("searchRepository.findPage", () => {
  it("pages newest first and ends with a null cursor", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push((await searchRepository.create(`s${i}`, "")).id);

    const first = await searchRepository.findPage(2, null);
    expect(first.searches.map((s) => s.id)).toEqual([ids[4], ids[3]]);
    expect(first.nextCursor).toBe(ids[3]);

    const second = await searchRepository.findPage(2, first.nextCursor);
    expect(second.searches.map((s) => s.id)).toEqual([ids[2], ids[1]]);
    expect(second.nextCursor).toBe(ids[1]);

    const last = await searchRepository.findPage(2, second.nextCursor);
    expect(last.searches.map((s) => s.id)).toEqual([ids[0]]);
    expect(last.nextCursor).toBeNull();
  });

  it("has no next cursor when the results fit exactly in one page", async () => {
    await searchRepository.create("a", "");
    await searchRepository.create("b", "");

    expect((await searchRepository.findPage(2, null)).nextCursor).toBeNull();
  });
});

describe("searchRepository.markInterrupted", () => {
  it("fails every running search and keeps its saved cars", async () => {
    const first = await searchRepository.create("first", "");
    const second = await searchRepository.create("second", "");
    await saveCar(first.id, "https://alpha.test/car/1");
    await saveCar(first.id, "https://alpha.test/car/2");

    const count = await searchRepository.markInterrupted("restarted");

    expect(count).toBe(2);
    const interrupted = await searchRepository.findById(first.id);
    expect(interrupted).toMatchObject({ status: "failed", failureReason: "restarted", carsFound: 2 });
    expect(interrupted?.cars).toHaveLength(2);
    expect(await searchRepository.findById(second.id)).toMatchObject({
      status: "failed",
      failureReason: "restarted",
      carsFound: 0,
    });
  });

  it("leaves closed searches untouched", async () => {
    const done = await searchRepository.create("done", "");
    await searchRepository.markDone(done.id, 10, null, "beta failed");
    const failed = await searchRepository.create("failed", "");
    await searchRepository.markFailed(failed.id, "boom", 20);
    const cancelled = await searchRepository.create("cancelled", "");
    await searchRepository.markCancelled(cancelled.id, "cancelled", 30);
    const before = await searchRepository.findPage(50, null);

    const count = await searchRepository.markInterrupted("restarted");

    expect(count).toBe(0);
    expect(await searchRepository.findPage(50, null)).toEqual(before);
  });
});

describe("searchRepository.markFailed", () => {
  it("fails the search and counts the cars it saved before failing", async () => {
    const search = await searchRepository.create("partial", "");
    await saveCar(search.id, "https://alpha.test/car/1");
    await saveCar(search.id, "https://alpha.test/car/2");

    await searchRepository.markFailed(search.id, "db locked", 40);

    expect(await searchRepository.findById(search.id)).toMatchObject({
      status: "failed",
      failureReason: "db locked",
      carsFound: 2,
    });
  });
});
