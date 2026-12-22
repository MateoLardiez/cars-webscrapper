import dotenv from "dotenv";
import { createApp } from "./app.js";
import { readServerConfig } from "./lib/serverConfig.js";
import { cancelRunningSearches, failInterruptedSearches } from "./services/searchService.js";
import { disconnectDatabase } from "./lib/db.js";
import { createShutdown } from "./lib/shutdown.js";

dotenv.config();

const app = createApp();
const { port, host } = readServerConfig(process.env);

// Before listening, so no search of this process can be caught by it
const interrupted = await failInterruptedSearches();
if (interrupted > 0) console.log(`Marked ${interrupted} interrupted search(es) as failed`);

const server = app.listen(port, host, (error) => {
  // Express also calls this when listening fails, e.g. the port is taken
  if (error) throw error;
  console.log(`Backend running on http://${host}:${port}`);
});

// Docker stops the container with SIGTERM, and Ctrl+C sends SIGINT
const shutdown = createShutdown({
  server,
  cancelSearches: cancelRunningSearches,
  disconnectDb: disconnectDatabase,
  exit: (code) => process.exit(code),
  // Under Docker's 10 s grace period, so the process exits on its own before SIGKILL
  forceExitAfterMs: 8_000,
  // Ctrl+C reaches the backend twice under `npm run dev`: the terminal signals the whole
  // process group and tsx watch relays the signal to its child
  repeatWindowMs: 1_000,
});
const onSignal = (signal: NodeJS.Signals) => {
  console.log(`${signal} received, shutting down`);
  shutdown();
};
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
