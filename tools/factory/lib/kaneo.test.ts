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
});
