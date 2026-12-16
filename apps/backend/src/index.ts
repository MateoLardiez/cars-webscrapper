import express from "express";
import dotenv from "dotenv";
import { searchRouter } from "./routers/searchRouter.js";
import { catalogRouter } from "./routers/catalogRouter.js";
import { readServerConfig } from "./lib/serverConfig.js";
import { failInterruptedSearches } from "./services/searchService.js";

dotenv.config();

const app = express();
const { port, host } = readServerConfig(process.env);

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/searches", searchRouter);
app.use("/catalog", catalogRouter);

// Before listening, so no search of this process can be caught by it
const interrupted = await failInterruptedSearches();
if (interrupted > 0) console.log(`Marked ${interrupted} interrupted search(es) as failed`);

app.listen(port, host, (error) => {
  // Express also calls this when listening fails, e.g. the port is taken
  if (error) throw error;
  console.log(`Backend running on http://${host}:${port}`);
});
