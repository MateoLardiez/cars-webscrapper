import express from "express";
import dotenv from "dotenv";
import { searchRouter } from "./routers/searchRouter.js";
import { catalogRouter } from "./routers/catalogRouter.js";
import { failInterruptedSearches } from "./services/searchService.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT;

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/searches", searchRouter);
app.use("/catalog", catalogRouter);

// Before listening, so no search of this process can be caught by it
const interrupted = await failInterruptedSearches();
if (interrupted > 0) console.log(`Marked ${interrupted} interrupted search(es) as failed`);

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
