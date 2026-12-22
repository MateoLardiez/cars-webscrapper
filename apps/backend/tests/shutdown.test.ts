import { afterEach, describe, expect, it, vi } from "vitest";
import { createShutdown } from "../src/lib/shutdown.js";

// A server whose close callback runs only when the test says so, like one that
// waits for its open connections to end
function setup(overrides: { disconnectDb?: () => Promise<unknown> } = {}) {
  let onClosed: (() => void) | undefined;
  // The steps in the order they ran
  const steps: string[] = [];
  const deps = {
    server: {
      close: vi.fn((callback: () => void) => {
        steps.push("close");
        onClosed = callback;
      }),
    },
    cancelSearches: vi.fn(async () => {
      steps.push("cancel");
    }),
    disconnectDb: vi.fn(async () => {
      steps.push("disconnect");
      if (overrides.disconnectDb) await overrides.disconnectDb();
    }),
    exit: vi.fn(),
    forceExitAfterMs: 8_000,
    repeatWindowMs: 1_000,
  };
  return { deps, steps, handler: createShutdown(deps), finishClosing: () => onClosed?.() };
}

describe("createShutdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops the server and cancels the searches before disconnecting the database", async () => {
    const { deps, steps, handler, finishClosing } = setup();

    handler();

    expect(steps).toEqual(["close", "cancel"]);
    expect(deps.exit).not.toHaveBeenCalled();

    finishClosing();

    await vi.waitFor(() => expect(deps.exit).toHaveBeenCalledWith(0));
    expect(steps).toEqual(["close", "cancel", "disconnect"]);
  });

  it("ignores a repeat of the first signal inside the repeat window", () => {
    vi.useFakeTimers();
    const { deps, handler } = setup();

    handler();
    vi.advanceTimersByTime(999);
    handler();

    expect(deps.exit).not.toHaveBeenCalled();
    expect(deps.cancelSearches).toHaveBeenCalledTimes(1);
  });

  it("exits at once with code 1 when a signal arrives after the repeat window", () => {
    vi.useFakeTimers();
    const { deps, handler } = setup();

    handler();
    vi.advanceTimersByTime(1_000);
    handler();

    expect(deps.exit).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(1);
    expect(deps.cancelSearches).toHaveBeenCalledTimes(1);
  });

  it("forces the exit with code 1 when the server does not close in time", () => {
    vi.useFakeTimers();
    const { deps, handler } = setup();

    handler();
    vi.advanceTimersByTime(7_999);
    expect(deps.exit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(deps.exit).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(1);
  });

  it("exits with code 1 when the database cannot be disconnected", async () => {
    const { deps, handler, finishClosing } = setup({
      disconnectDb: async () => {
        throw new Error("database is locked");
      },
    });

    handler();
    finishClosing();

    await vi.waitFor(() => expect(deps.exit).toHaveBeenCalledWith(1));
    expect(deps.exit).toHaveBeenCalledTimes(1);
  });
});
