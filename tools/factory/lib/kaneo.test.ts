import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchTaskStatus } from "./kaneo.ts";

describe("Kaneo calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.FACTORY_KANEO_TIMEOUT_MS;
  });

  it("gives up on a Kaneo that does not answer, instead of waiting forever", async () => {
    process.env.FACTORY_KANEO_TIMEOUT_MS = "50";
    // A fetch that only ends when its signal aborts, like a server that never replies.
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );

    await expect(fetchTaskStatus("api-key", "task-1")).rejects.toThrow(/no respondió en 0.05 s/);
  });

  it("keeps the same limit while the body is read, not only until the headers arrive", async () => {
    process.env.FACTORY_KANEO_TIMEOUT_MS = "50";
    // The headers arrive at once, then the body never does.
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
            }),
        }),
    );

    await expect(fetchTaskStatus("api-key", "task-1")).rejects.toThrow(/no respondió en 0.05 s/);
  });
});
