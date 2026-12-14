import { createServer as createBackend, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import config from "../../vite.config.js";

let backend: Server | undefined;
let devServer: ViteDevServer | undefined;

afterEach(async () => {
  await devServer?.close();
  backend?.closeAllConnections();
  backend?.close();
});

const portOf = (server: { address: () => AddressInfo | string | null }) => (server.address() as AddressInfo).port;

describe("dev server proxy", () => {
  it("ends the browser's response when the backend drops it halfway", async () => {
    // A backend that dies while streaming a search
    backend = createBackend((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: {}\n\n", () => setTimeout(() => res.destroy(), 50));
    });
    await new Promise<void>((resolve) => backend!.listen(0, "127.0.0.1", resolve));

    const proxy = config.server?.proxy?.["/searches"];
    if (typeof proxy !== "object") throw new Error("No proxy for /searches");
    devServer = await createServer({
      configFile: false,
      logLevel: "silent",
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/searches": { ...proxy, target: `http://127.0.0.1:${portOf(backend)}` } },
      },
    });
    await devServer.listen();

    const res = await fetch(`http://127.0.0.1:${portOf(devServer.httpServer!)}/searches`, {
      signal: AbortSignal.timeout(2000),
    });

    // A clean end or a network error both do. A response left open ends in a TimeoutError.
    const outcome = await res.text().then(
      () => "ended",
      (err: Error) => err.name
    );
    expect(outcome).not.toBe("TimeoutError");
  });
});
