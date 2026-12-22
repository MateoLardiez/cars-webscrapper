import { describe, expect, it, vi } from "vitest";
import { CANCELLED_REASON, type SseEvent } from "@cars-webscrapper/shared";
import { CONNECTION_LOST_REASON, followSearch } from "./followSearch.js";
import type { SavedSearch } from "./reconcileSearch.js";

const saved: SavedSearch = {
  id: 7,
  createdAt: "2026-01-01T00:00:00.000Z",
  query: "any",
  sourceUrl: "",
  status: "failed",
  failureReason: "Interrumpida por un reinicio del servidor",
  durationMs: null,
  carsFound: 2,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
  filters: null,
  sites: [],
  cars: [],
};

const started: SseEvent = { type: "search_started", searchId: 7 };
const done: SseEvent = { type: "done", carsFound: 2, durationMs: 10, usage: null };

// A stream that sends these events and then closes, or fails with `error`
function streamOf(events: SseEvent[], error?: Error) {
  return async (onEvent: (event: SseEvent) => void) => {
    events.forEach(onEvent);
    if (error) throw error;
  };
}

function follow(overrides: Partial<Parameters<typeof followSearch>[0]>) {
  return followSearch({
    stream: streamOf([started]),
    load: vi.fn().mockResolvedValue(saved),
    signal: new AbortController().signal,
    onEvent: vi.fn(),
    onConnectionLost: vi.fn(),
    onCancel: vi.fn(),
    wait: { attempts: 2, delayMs: 0 },
    ...overrides,
  });
}

const lost = { saved: null, view: { status: "failed", summary: null, failure: CONNECTION_LOST_REASON } };

describe("followSearch", () => {
  it("has nothing to add when the stream ends with a final event", async () => {
    const load = vi.fn();
    const onEvent = vi.fn();

    expect(await follow({ stream: streamOf([started, done]), load, onEvent })).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenCalledExactlyOnceWith(done);
  });

  it("ignores an error that arrives after the final event", async () => {
    const stream = streamOf([started, done], new TypeError("network error"));

    expect(await follow({ stream })).toBeNull();
  });

  it("shows what was stored when the stream closes without a final event", async () => {
    const onConnectionLost = vi.fn();
    const load = vi.fn().mockResolvedValue(saved);

    expect(await follow({ load, onConnectionLost })).toEqual({
      saved,
      view: { status: "failed", summary: null, failure: saved.failureReason },
    });
    expect(load).toHaveBeenCalledWith(7);
    expect(onConnectionLost).toHaveBeenCalledOnce();
  });

  it("shows what was stored when reading the stream fails", async () => {
    const stream = streamOf([started], new TypeError("network error"));

    expect(await follow({ stream })).toMatchObject({ saved });
  });

  it("fails as connection lost when the search cannot be read back", async () => {
    const load = vi.fn().mockRejectedValue(new Error("HTTP 500"));

    expect(await follow({ load })).toEqual(lost);
  });

  it("fails as connection lost when the stream closes before naming the search", async () => {
    const load = vi.fn();

    expect(await follow({ stream: streamOf([]), load })).toEqual(lost);
    expect(load).not.toHaveBeenCalled();
  });

  it("translates a network error that happens before the search starts", async () => {
    const stream = streamOf([], new TypeError("Failed to fetch"));

    expect(await follow({ stream })).toEqual(lost);
  });

  it("keeps the reason of a request the backend rejected", async () => {
    const stream = streamOf([], new Error("Filtros inválidos"));
    const onConnectionLost = vi.fn();

    expect(await follow({ stream, onConnectionLost })).toEqual({
      saved: null,
      view: { status: "failed", summary: null, failure: "Filtros inválidos" },
    });
    expect(onConnectionLost).toHaveBeenCalledOnce();
  });

  it("stays cancelled when the user cancels and nothing can be read back", async () => {
    const controller = new AbortController();
    const onCancel = vi.fn();
    const onConnectionLost = vi.fn();
    const stream = async (onEvent: (event: SseEvent) => void) => {
      onEvent(started);
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    const load = vi.fn().mockRejectedValue(new Error("HTTP 500"));

    expect(await follow({ stream, load, signal: controller.signal, onCancel, onConnectionLost })).toEqual({
      saved: null,
      view: { status: "cancelled", summary: null, failure: null },
    });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConnectionLost).not.toHaveBeenCalled();
  });

  it("can be cancelled while reading back a lost search", async () => {
    const controller = new AbortController();
    const onCancel = vi.fn();
    const load = vi.fn().mockImplementation(async () => {
      controller.abort();
      return { ...saved, failureReason: CANCELLED_REASON };
    });

    expect(await follow({ load, signal: controller.signal, onCancel })).toMatchObject({
      view: { status: "cancelled" },
    });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("rethrows an error of onEvent instead of reading the search back", async () => {
    const load = vi.fn();
    const onEvent = vi.fn(() => {
      throw new Error("boom");
    });

    await expect(follow({ stream: streamOf([started, done]), load, onEvent })).rejects.toThrow("boom");
    expect(load).not.toHaveBeenCalled();
  });

  it("rethrows an error of onEvent for the final event too", async () => {
    const onEvent = vi.fn((event: { type: string }) => {
      if (event.type === "done") throw new Error("boom");
    });

    await expect(follow({ stream: streamOf([started, done]), onEvent })).rejects.toThrow("boom");
  });
});
