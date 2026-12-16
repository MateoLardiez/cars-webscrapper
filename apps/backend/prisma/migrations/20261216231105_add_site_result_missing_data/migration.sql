-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_SiteResult" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "searchId" INTEGER NOT NULL,
    "site" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "carsFound" INTEGER NOT NULL DEFAULT 0,
    "unreadable" INTEGER NOT NULL DEFAULT 0,
    "missingData" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "SiteResult_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES "Search" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SiteResult" ("carsFound", "id", "reason", "searchId", "site", "status", "truncated", "unreadable") SELECT "carsFound", "id", "reason", "searchId", "site", "status", "truncated", "unreadable" FROM "SiteResult";
DROP TABLE "SiteResult";
ALTER TABLE "new_SiteResult" RENAME TO "SiteResult";
CREATE INDEX "SiteResult_searchId_idx" ON "SiteResult"("searchId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
