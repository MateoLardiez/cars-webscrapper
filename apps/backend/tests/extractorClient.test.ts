import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carsCli, createExtractor } from "../src/services/search/extractorClient.js";

const execFile = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({ execFile }));

function cliReturning(output: unknown) {
  const calls: string[][] = [];
  const extractor = createExtractor(async (args) => {
    calls.push(args);
    return JSON.stringify(output);
  });
  return { extractor, calls };
}

describe("createExtractor", () => {
  it("passes the list and details commands to the CLI", async () => {
    const { extractor, calls } = cliReturning({ supported: false, error: "No adapter for this site." });
    await extractor.site("https://a.com");
    await extractor.list("https://a.com");
    await extractor.list("https://a.com", {
      min_km: null,
      max_km: 100000,
      min_price: null,
      max_price: null,
      transmission: "manual",
      brand: null,
      model: null,
    });
    await extractor.details(["https://a.com/1", "https://a.com/2"]);
    expect(calls).toEqual([
      ["site", "https://a.com"],
      ["list", "https://a.com"],
      [
        "list",
        "https://a.com",
        '{"min_km":null,"max_km":100000,"min_price":null,"max_price":null,"transmission":"manual","brand":null,"model":null}',
      ],
      ["details", "https://a.com/1", "https://a.com/2"],
    ]);
  });

  it("parses a results page", async () => {
    const page = {
      supported: true,
      url_used: "https://www.kavak.com/ar/usados",
      listings: [
        {
          name: "Ford Ka",
          brand: "Ford",
          model: "Ka",
          link: "https://www.kavak.com/ar/venta/1",
          year: 2018,
          km: 75368,
          transmission: "Manual",
          price: 12140000,
          currency: "ARS",
        },
      ],
      next_page_url: null,
    };
    const { extractor } = cliReturning(page);
    expect(await extractor.list("https://www.kavak.com/ar")).toEqual(page);
  });

  it("keeps the whole car a card may carry", async () => {
    const listing = {
      name: "Ford Ka",
      brand: "Ford",
      model: "Ka",
      year: 2018,
      km: 75368,
      price_original: 12140000,
      currency_original: "ARS",
      transmission: "Manual",
      color: "Gris",
      characteristics: "Hatchback, Nafta",
      link: "https://a.com/1",
    };
    const card = {
      name: "Ford Ka",
      brand: "Ford",
      model: "Ka",
      link: "https://a.com/1",
      year: 2018,
      km: 75368,
      transmission: "Manual",
      price: 12140000,
      currency: "ARS",
      listing,
    };
    const page = { supported: true, url_used: "https://a.com", listings: [card], next_page_url: null };
    const { extractor } = cliReturning(page);
    expect(await extractor.list("https://a.com")).toEqual(page);
  });

  it("parses details with a failing listing in the batch", async () => {
    const result = {
      supported: true,
      results: [
        { url: "https://a.com/1", error: "ListingGone: Listing not available", gone: true },
        { url: "https://a.com/2", error: "RuntimeError: HTTP 500" },
      ],
    };
    const { extractor } = cliReturning(result);
    expect(await extractor.details(["https://a.com/1"])).toEqual(result);
  });

  it("lists the sites a search runs on", async () => {
    const sites = { sites: [{ id: "kavak", start_url: "https://www.kavak.com/ar/usados", currency: "ARS" }] };
    const { extractor, calls } = cliReturning(sites);
    expect(await extractor.sites()).toEqual(sites);
    expect(calls).toEqual([["sites"]]);
  });

});

describe("failure reasons", () => {
  const COMMAND = "/home/me/.venv/bin/python /home/me/cars_cli.py details https://a.com/1";
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
  });

  function processFailingWith(message: string, props: Record<string, unknown>) {
    const error = Object.assign(new Error(message), props);
    execFile.mockImplementation((_file, _args, _options, callback) => callback(error));
    return error;
  }

  const logged = () => log.mock.calls.flat().join("\n");

  it.each([
    [
      "Scrapling is not installed",
      "spawn /home/me/.venv/bin/python ENOENT",
      { code: "ENOENT" },
      "Scrapling no está instalado. Ejecutá: npm run setup:scrapling",
    ],
    [
      "the process timed out",
      `Command failed: ${COMMAND}`,
      { killed: true, code: null, signal: "SIGTERM" },
      "El sitio tardó demasiado en responder",
    ],
    [
      "the process exits with an error",
      `Command failed: ${COMMAND}`,
      { killed: false, code: 1, signal: null },
      "Falló el lector del sitio",
    ],
  ])("gives a short reason when %s, and logs the original", async (_case, message, props, reason) => {
    processFailingWith(message, props);

    await expect(carsCli()(["details", "https://a.com/1"])).rejects.toThrow(new Error(reason));

    expect(logged()).toContain(message);
  });

  it("logs only the end of a long stderr", async () => {
    const stderr = `${"x".repeat(10_000)}ValueError: boom`;
    processFailingWith(`Command failed: ${COMMAND}\n${stderr}`, { code: 1, stderr });

    await expect(carsCli()(["sites"])).rejects.toThrow();

    expect(logged()).toContain("ValueError: boom");
    expect(logged().length).toBeLessThan(5_000);
  });

  it("leaves the error of an aborted call as it is", async () => {
    const abort = new AbortController();
    abort.abort();
    const error = processFailingWith("The operation was aborted", { name: "AbortError", code: "ABORT_ERR" });

    await expect(carsCli(abort.signal)(["sites"])).rejects.toBe(error);

    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["is not JSON", "Traceback: /home/me/cars_cli.py"],
    ["has an unexpected shape", JSON.stringify({ supported: true, listings: "not a list" })],
  ])("gives a short reason when the output %s", async (_case, output) => {
    const extractor = createExtractor(async () => output);

    await expect(extractor.list("https://a.com")).rejects.toThrow(
      new Error("Respuesta inesperada del lector del sitio")
    );

    expect(log).toHaveBeenCalled();
  });
});
