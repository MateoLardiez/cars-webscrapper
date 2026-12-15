import type { Request, Response } from "express";
import { searchRepository } from "../repositories/searchRepository.js";
import { getSearchDetail, runSearch } from "../services/searchService.js";
import { parseSearchId, parseSearchRequest } from "../services/search/request.js";
import { tryAcquireSearchSlot } from "../services/search/searchSlots.js";
import { canonicalTransmission } from "../services/search/filters.js";

export const searchController = {
  async create(req: Request, res: Response) {
    const parsed = parseSearchRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    // Before the SSE opens, so the client gets a plain JSON error it can show
    const release = tryAcquireSearchSlot();
    if (!release) {
      res.status(429).json({ error: "Hay demasiadas búsquedas en curso, probá en unos minutos" });
      return;
    }
    try {
      await runSearch(parsed.filters, res);
    } finally {
      release();
    }
  },

  async list(_req: Request, res: Response) {
    const searches = await searchRepository.findAll();
    res.json(searches);
  },

  async getById(req: Request, res: Response) {
    const raw = req.params["id"];
    const id = typeof raw === "string" ? parseSearchId(raw) : null;
    if (id === null) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const search = await getSearchDetail(id);
    if (!search) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    // Searches saved before transmission was normalized still hold the raw site text
    const cars = search.cars.map((car) => ({
      ...car,
      transmission: canonicalTransmission(car.transmission),
    }));
    res.json({ ...search, cars });
  },
};
