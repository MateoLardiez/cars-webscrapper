/**
 * How the dispatcher prints to the terminal: one line per event, with the time, the task and a mark.
 * The full output of each agent goes to a file instead (tools/factory/runs/logs/CW-N.log).
 */

export type Mark = "start" | "ok" | "fail" | "wait" | "info";

const MARKS: Record<Mark, string> = { start: "▶", ok: "✓", fail: "✗", wait: "…", info: "·" };

export function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** `15:28 CW-40 ▶ implementando`, or without a task: `15:28       · nada para tomar`. */
export function formatLine(date: Date, taskNumber: number | null, mark: Mark, message: string): string {
  const task = (taskNumber === null ? "" : `CW-${taskNumber}`).padEnd(6);
  return `${hhmm(date)} ${task} ${MARKS[mark]} ${message}`;
}

export interface StatusInput {
  /** Tasks with an agent running (or waiting for Crysk), with when it started. */
  running: { taskNumber: number; startedAt: Date }[];
  waitingHuman: number;
  queued: number;
}

/** `en curso: CW-37 (12m), CW-38 (5m) · esperan humano: 4 · en cola: 3` */
export function formatStatus(now: Date, status: StatusInput): string {
  const running =
    status.running.length === 0
      ? "ninguna"
      : status.running
          .map(({ taskNumber, startedAt }) => `CW-${taskNumber} (${Math.floor((now.getTime() - startedAt.getTime()) / 60000)}m)`)
          .join(", ");
  return `en curso: ${running} · esperan humano: ${status.waitingHuman} · en cola: ${status.queued}`;
}
