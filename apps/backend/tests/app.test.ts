import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Response } from "express";
import { createApp } from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { searchRepository } from "../src/repositories/searchRepository.js";

vi.mock("../src/repositories/searchRepository.js", () => ({
  searchRepository: { findPage: vi.fn() },
}));

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function postSearch(body: string, contentType = "application/json") {
  return fetch(`${baseUrl}/searches`, { method: "POST", headers: { "Content-Type": contentType }, body });
}

describe("API errors", () => {
  it("answers 400 in JSON for a malformed body", async () => {
    const res = await postSearch("{bad");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "El cuerpo del pedido no es un JSON válido" });
  });

  it("keeps the status of other client errors with a generic message", async () => {
    const res = await postSearch(JSON.stringify({ brand: "x".repeat(200_000) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "El pedido no es válido" });
  });

  it("answers 500 in JSON and logs the detail for an unexpected error", async () => {
    const failure = new Error("database is locked");
    vi.mocked(searchRepository.findPage).mockRejectedValueOnce(failure);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await fetch(`${baseUrl}/searches`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Error interno del servidor" });
    expect(log).toHaveBeenCalledWith(failure);
  });

  it("answers 404 in JSON for an unknown route", async () => {
    const res = await fetch(`${baseUrl}/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "No existe la ruta" });
  });

  it("delegates to Express once the headers were sent", () => {
    const failure = new Error("stream broke");
    const res = { headersSent: true, status: vi.fn(), json: vi.fn() };
    const next = vi.fn();
    errorHandler(failure, {} as never, res as unknown as Response, next);
    expect(next).toHaveBeenCalledWith(failure);
    expect(res.status).not.toHaveBeenCalled();
  });
});
