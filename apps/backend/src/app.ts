import express from "express";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { searchRouter } from "./routers/searchRouter.js";
import { catalogRouter } from "./routers/catalogRouter.js";

export function createApp() {
  const app = express();

  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/searches", searchRouter);
  app.use("/catalog", catalogRouter);

  // Must stay last: they only catch what nothing above handled
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
