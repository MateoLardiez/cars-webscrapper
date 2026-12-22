import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasPendingFailure, isAgentRunning, readRun, recordRunFailure, runFile } from "./runs.ts";
import type { RunningAgent } from "../ui/src/lib/runningAgent.ts";

let runsDir: string;
let children: ChildProcess[] = [];

beforeEach(() => {
  runsDir = mkdtempSync(join(tmpdir(), "factory-runs-"));
});

afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  children = [];
  rmSync(runsDir, { recursive: true, force: true });
});

function liveProcess(): ChildProcess {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  children.push(child);
  return child;
}

function agent(pid: number, startedAt = new Date()): RunningAgent {
  return {
    taskNumber: 17,
    taskId: "task-17",
    taskTitle: "Crawl delay",
    branch: "agent/CW-17-crawl-delay",
    worktree: "/tmp/CW-17",
    pid,
    startedAt: startedAt.toISOString(),
  };
}

describe("isAgentRunning", () => {
  it("is true for the process launched when the run file says", () => {
    expect(isAgentRunning(agent(liveProcess().pid!))).toBe(true);
  });

  it("is false once that process ended", async () => {
    const child = liveProcess();
    const closed = new Promise((resolve) => child.on("close", resolve));
    child.kill("SIGKILL");
    await closed;

    expect(isAgentRunning(agent(child.pid!))).toBe(false);
  });

  it("is false when the pid now belongs to a process started later (reused after a reboot)", () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    expect(isAgentRunning(agent(liveProcess().pid!, yesterday))).toBe(false);
  });
});

describe("readRun", () => {
  it("returns the agent recorded for the task", () => {
    const recorded = agent(1234);
    writeFileSync(runFile(runsDir, 17), JSON.stringify(recorded));

    expect(readRun(runsDir, 17)).toEqual(recorded);
  });

  it("returns null when there is no file", () => {
    expect(readRun(runsDir, 17)).toBeNull();
  });

  it("returns null for a file cut halfway", () => {
    writeFileSync(runFile(runsDir, 17), '{"taskNumber": 17,');

    expect(readRun(runsDir, 17)).toBeNull();
  });
});

describe("recordRunFailure", () => {
  it("keeps the failure next to the agent recorded for the task", () => {
    const recorded = agent(1234);
    writeFileSync(runFile(runsDir, 17), JSON.stringify(recorded));

    recordRunFailure(runsDir, 17, "claude was killed by SIGKILL");

    expect(readRun(runsDir, 17)).toEqual({ ...recorded, failure: "claude was killed by SIGKILL" });
  });

  it("writes nothing when there is no run file", () => {
    recordRunFailure(runsDir, 17, "claude was killed by SIGKILL");

    expect(readRun(runsDir, 17)).toBeNull();
  });
});

describe("hasPendingFailure", () => {
  const task = { id: "task-17", number: 17 };

  it("is true for the task whose run failed", () => {
    writeFileSync(runFile(runsDir, 17), JSON.stringify({ ...agent(1234), failure: "claude was killed by SIGKILL" }));

    expect(hasPendingFailure(runsDir, task)).toBe(true);
  });

  it("is false for a run that did not fail", () => {
    writeFileSync(runFile(runsDir, 17), JSON.stringify(agent(1234)));

    expect(hasPendingFailure(runsDir, task)).toBe(false);
  });

  it("is false when there is no run file", () => {
    expect(hasPendingFailure(runsDir, task)).toBe(false);
  });

  it("is false for another task's run file", () => {
    writeFileSync(runFile(runsDir, 17), JSON.stringify({ ...agent(1234), taskId: "task-99", failure: "boom" }));

    expect(hasPendingFailure(runsDir, task)).toBe(false);
  });
});
