/**
 * The dispatcher's runs folder: one JSON file per running agent (CW-N.json), and whether the process
 * it records is still that agent.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseRunningAgent, type RunningAgent } from "../ui/src/lib/runningAgent.ts";

/** The run file is written right after the spawn, so the two times differ by far less than this. */
const START_TOLERANCE_MS = 60 * 1000;

export function runFile(runsDir: string, taskNumber: number): string {
  return join(runsDir, `CW-${taskNumber}.json`);
}

/** Null when there is no file, or it is unreadable (e.g. cut halfway by a power loss). */
export function readRun(runsDir: string, taskNumber: number): RunningAgent | null {
  try {
    return parseRunningAgent(JSON.parse(readFileSync(runFile(runsDir, taskNumber), "utf8")));
  } catch {
    return null;
  }
}

/**
 * Keeps why the run failed, for when its PR cannot be checked now. Does nothing without a run file
 * (the agent never started, so there is nothing to recover).
 */
export function recordRunFailure(runsDir: string, taskNumber: number, failure: string): void {
  const agent = readRun(runsDir, taskNumber);
  if (!agent) return;
  writeFileSync(runFile(runsDir, taskNumber), JSON.stringify({ ...agent, failure }, null, 2));
}

/**
 * True while the task's run failed and recovery has not ended it yet. Until then its PR must not be
 * merged: the run failed, so recovery decides how it ends.
 */
export function hasPendingFailure(runsDir: string, task: { id: string; number: number }): boolean {
  const agent = readRun(runsDir, task.number);
  return agent?.taskId === task.id && Boolean(agent.failure);
}

/** Seconds the process has been running, or null if there is none with that pid. */
function elapsedSeconds(pid: number): number | null {
  try {
    const output = execFileSync("ps", ["-o", "etimes=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return Number(output.trim());
  } catch (error) {
    // `ps` exits 1 when the pid does not exist. Anything else (no `ps`) says nothing about the agent.
    if ((error as { status?: unknown }).status === 1) return null;
    throw error;
  }
}

/**
 * The pid alone is not enough: after a reboot it may belong to another process. The command line does
 * not help either, since claude rewrites it. A process that started after the run file was written is
 * not the agent.
 */
export function isAgentRunning(agent: RunningAgent): boolean {
  const elapsed = elapsedSeconds(agent.pid);
  if (elapsed === null) return false;
  return Date.now() - elapsed * 1000 <= Date.parse(agent.startedAt) + START_TOLERANCE_MS;
}
