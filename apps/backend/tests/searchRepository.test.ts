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
    db: new PrismaClient({ datasourceUrl: `file:${join(testDir, "test.db")}` }),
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
    const timedOut = await searchRepository.create("timeout", "");
    await searchRepository.markTimeout(timedOut.id, 30);
    const before = await searchRepository.findAll();

    const count = await searchRepository.markInterrupted("restarted");

    expect(count).toBe(0);
    expect(await searchRepository.findAll()).toEqual(before);
  });
});
