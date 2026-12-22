import { PrismaClient } from "../generated/prisma/index.js";

export const db = new PrismaClient();

// Closes the SQLite connection. Used once, at shutdown, after the last write
export function disconnectDatabase() {
  return db.$disconnect();
}
