import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPolling } from "./polling.js";

const visible = () => false;

describe("startPolling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the task every interval until it says there is nothing left", async () => {
    const task = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    startPolling(task, { intervalMs: 100, isHidden: visible });

    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("goes on after a failed request", async () => {
    const task = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(false);
    startPolling(task, { intervalMs: 100, isHidden: visible });

    await vi.advanceTimersByTimeAsync(200);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("requests nothing while the page is hidden", async () => {
    let hidden = true;
    const task = vi.fn().mockResolvedValue(true);
    const stop = startPolling(task, { intervalMs: 100, isHidden: () => hidden });

    await vi.advanceTimersByTimeAsync(500);
    expect(task).not.toHaveBeenCalled();

    hidden = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not start a request before the previous one answers", async () => {
    const task = vi.fn().mockReturnValue(new Promise<boolean>(() => {}));
    startPolling(task, { intervalMs: 100, isHidden: visible });

    await vi.advanceTimersByTimeAsync(500);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("stops, also when a request is still in flight", async () => {
    let answer: (more: boolean) => void = () => {};
    const task = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const stop = startPolling(task, { intervalMs: 100, isHidden: visible });

    await vi.advanceTimersByTimeAsync(100);
    stop();
    answer(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
