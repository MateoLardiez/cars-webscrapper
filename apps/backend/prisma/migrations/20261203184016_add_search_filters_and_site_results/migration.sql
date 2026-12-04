-- AlterTable
ALTER TABLE "Search" ADD COLUMN "filters" TEXT;

-- CreateTable
CREATE TABLE "SiteResult" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "searchId" INTEGER NOT NULL,
    "site" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "carsFound" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    CONSTRAINT "SiteResult_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES "Search" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "SiteResult_searchId_idx" ON "SiteResult"("searchId");
