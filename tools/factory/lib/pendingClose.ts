/**
 * Closes that hand a task to a human take several Kaneo writes. What has to be applied is recorded
 * here before the first one, so a later poll can finish a close that failed halfway.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "./json.ts";

export interface PendingClose {
  /** escalate: to in-review. return: back to to-do. */
  kind: "escalate" | "return";
  taskId: string;
  taskNumber: number;
  reason: string;
  pr: number | null;
  /** When the close started, to tell its comment apart from one of an earlier round. */
  since: string;
  /** Writes and notices already done. A retry skips them, so it does not undo what a human did since. */
  applied: CloseWrite[];
}

const CLOSE_WRITES = ["comment", "status", "humanLabel", "agentLabel", "notices"] as const;
export type CloseWrite = (typeof CLOSE_WRITES)[number];

function isCloseWrite(value: unknown): value is CloseWrite {
  return (CLOSE_WRITES as readonly unknown[]).includes(value);
}

/** Records that could not be written to disk: they last only as long as this dispatcher. */
const unsaved = new Map<string, PendingClose>();

/** A subfolder: the factory UI reads every JSON file directly in runs/ as a running agent. */
function closeFile(runsDir: string, taskNumber: number): string {
  return join(runsDir, "closes", `CW-${taskNumber}.json`);
}

/** Throws if the disk cannot be written. The record is then kept in memory. */
export function savePendingClose(runsDir: string, close: PendingClose): void {
  const file = closeFile(runsDir, close.taskNumber);
  try {
    mkdirSync(join(runsDir, "closes"), { recursive: true });
    // Renamed into place, so a cut never leaves half a record.
    writeFileSync(`${file}.tmp`, JSON.stringify(close, null, 2));
    renameSync(`${file}.tmp`, file);
    unsaved.delete(close.taskId);
  } catch (error) {
    unsaved.set(close.taskId, close);
    throw error;
  }
}

function parsePendingClose(raw: unknown): PendingClose | null {
  if (
    !isRecord(raw) ||
    (raw.kind !== "escalate" && raw.kind !== "return") ||
    typeof raw.taskId !== "string" ||
    typeof raw.taskNumber !== "number" ||
    typeof raw.reason !== "string" ||
    (raw.pr !== null && typeof raw.pr !== "number") ||
    typeof raw.since !== "string" ||
    !Array.isArray(raw.applied)
  ) {
    return null;
  }
  const { kind, taskId, taskNumber, reason, pr, since } = raw;
  return { kind, taskId, taskNumber, reason, pr, since, applied: raw.applied.filter(isCloseWrite) };
}

export function readPendingClose(runsDir: string, task: { id: string; number: number }): PendingClose | null {
  const kept = unsaved.get(task.id);
  if (kept) return kept;
  try {
    const close = parsePendingClose(JSON.parse(readFileSync(closeFile(runsDir, task.number), "utf8")));
    return close?.taskId === task.id ? close : null;
  } catch {
    return null;
  }
}

export function dropPendingClose(runsDir: string, task: { id: string; number: number }): void {
  const file = closeFile(runsDir, task.number);
  try {
    rmSync(file, { force: true });
  } catch (error) {
    // Throws also when the record could never be written, e.g. a file where its folder goes. A record
    // still on disk is stale: the one in memory must stay, or its old progress would be applied again.
    if (existsSync(file)) throw error;
  }
  unsaved.delete(task.id);
}
