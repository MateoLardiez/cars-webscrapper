// ---------- terminal output (format in lib/log.ts) ----------
import { formatLine, type Mark } from "./log.ts";
import type { Task } from "./select.ts";

export function log(task: Task | null, mark: Mark, message: string): void {
  console.log(formatLine(new Date(), task?.number ?? null, mark, message));
}

export function logError(task: Task | null, message: string, error?: unknown): void {
  const detail = error === undefined ? "" : `: ${error instanceof Error ? error.message : String(error)}`;
  console.error(formatLine(new Date(), task?.number ?? null, "fail", `${message}${detail}`));
}

/** Last message printed per task (or "" for the dispatcher), so a state repeated every poll prints once. */
const lastMessage = new Map<string, string>();

export function logChanged(task: Task | null, mark: Mark, message: string): void {
  const key = task?.id ?? "";
  if (lastMessage.get(key) === message) return;
  lastMessage.set(key, message);
  log(task, mark, message);
}

/** Forgets the last message of a task, so the next one prints even if it repeats. */
export function forgetMessage(task: Task): void {
  lastMessage.delete(task.id);
}
