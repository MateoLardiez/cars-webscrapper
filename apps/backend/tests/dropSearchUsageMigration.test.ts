import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "../src/generated/prisma/index.js";

const MIGRATION = "20261224193000_drop_search_usage";
const migrationsDir = fileURLToPath(new URL("../prisma/migrations", import.meta.url));

// A throwaway SQLite file. One connection, so the statements run in order on it
const testDir = mkdtempSync(join(tmpdir(), "drop-search-usage-"));
const db = new PrismaClient({ datasourceUrl: `file:${join(testDir, "test.db")}?connection_limit=1` });

async function applyMigration(name: string) {
  const sql = readFileSync(join(migrationsDir, name, "migration.sql"), "utf8");
  // Prisma runs one statement per call
  for (const statement of sql.replace(/--.*$/gm, "").split(";")) {
    if (statement.trim()) await db.$executeRawUnsafe(statement);
  }
}

afterAll(async () => {
  await db.$disconnect();
  rmSync(testDir, { recursive: true, force: true });
});

describe("migration that drops the usage columns", () => {
  it("keeps the old searches with their cars and site results", async () => {
    const earlier = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name < MIGRATION)
      .map((entry) => entry.name)
      .sort();
    for (const name of earlier) await applyMigration(name);
    await db.$executeRawUnsafe(
      `INSERT INTO "Search" ("id", "createdAt", "query", "sourceUrl", "status", "carsFound", "inputTokens", "costUsd")
       VALUES (1, '2026-01-01T00:00:00.000Z', 'old search', '', 'done', 1, 120, 0.5)`
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "Car" ("searchId", "name", "link", "savedAt") VALUES (1, 'Ford Ka', 'https://example.com', '')`
    );
    await db.$executeRawUnsafe(`INSERT INTO "SiteResult" ("searchId", "site", "status") VALUES (1, 'kavak', 'done')`);

    await applyMigration(MIGRATION);

    const search = await db.search.findUnique({ where: { id: 1 }, include: { cars: true, sites: true } });
    expect(search).toMatchObject({ query: "old search", carsFound: 1 });
    expect(search?.cars).toHaveLength(1);
    expect(search?.sites).toHaveLength(1);
    const columns = await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM pragma_table_info('Search')`);
    expect(columns.map((column) => column.name).filter((name) => /tokens|cost/i.test(name))).toEqual([]);
  });
});
