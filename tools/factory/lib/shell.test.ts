import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { killGroup, run } from "./shell.ts";

describe("run", () => {
  it("resolves with the output of a command that finishes", async () => {
    const result = await run("echo", ["hola"], tmpdir());
    expect(result).toEqual({ code: 0, stdout: "hola\n", stderr: "" });
  });

  it("kills a command that hangs and rejects with a clear error", async () => {
    await expect(run("sleep", ["30"], tmpdir(), { timeoutMs: 200 })).rejects.toThrow(/sleep 30 no terminó en 0.2 s/);
  });
});

describe("killGroup", () => {
  it("sends SIGKILL to a group that ignores SIGTERM", async () => {
    // `trap '' TERM` makes the shell (and the sleep it starts) ignore SIGTERM. It prints "ready" once the trap is set.
    const child = spawn("sh", ["-c", "trap '' TERM; echo ready; sleep 30"], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error("the shell did not start");
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));

    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    killGroup(pid, 100);

    expect(await exited).toBe("SIGKILL");
  });
});
