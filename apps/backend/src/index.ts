import dotenv from "dotenv";
import { createApp } from "./app.js";
import { readServerConfig } from "./lib/serverConfig.js";
import { failInterruptedSearches } from "./services/searchService.js";

dotenv.config();

const app = createApp();
const { port, host } = readServerConfig(process.env);

// Before listening, so no search of this process can be caught by it
const interrupted = await failInterruptedSearches();
if (interrupted > 0) console.log(`Marked ${interrupted} interrupted search(es) as failed`);

app.listen(port, host, (error) => {
  // Express also calls this when listening fails, e.g. the port is taken
  if (error) throw error;
  console.log(`Backend running on http://${host}:${port}`);
});
