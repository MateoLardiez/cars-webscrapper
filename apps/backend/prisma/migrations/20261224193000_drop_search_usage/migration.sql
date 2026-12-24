-- Dropped in place: rebuilding "Search" would put its cars and site results at risk of a cascade delete
ALTER TABLE "Search" DROP COLUMN "cacheCreationTokens";
ALTER TABLE "Search" DROP COLUMN "cacheReadTokens";
ALTER TABLE "Search" DROP COLUMN "costUsd";
ALTER TABLE "Search" DROP COLUMN "inputTokens";
ALTER TABLE "Search" DROP COLUMN "outputTokens";
