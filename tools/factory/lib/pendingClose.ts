/**
 * Closes that hand a task to a human take several Kaneo writes. What has to be applied is recorded
 * here before the first one, so a later poll can finish a close that failed halfway.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
    typeof raw.since !== "string"
  ) {
    return null;
  }
  const { kind, taskId, taskNumber, reason, pr, since } = raw;
  return { kind, taskId, taskNumber, reason, pr, since };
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
  if (unsaved.delete(task.id)) return;
  rmSync(closeFile(runsDir, task.number), { force: true });
}
