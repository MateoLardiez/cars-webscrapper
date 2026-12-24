import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dropPendingClose, readPendingClose, savePendingClose, type PendingClose } from "./pendingClose.ts";

const task = { id: "task-17", number: 17 };
const close: PendingClose = {
  kind: "escalate",
  taskId: task.id,
  taskNumber: task.number,
  reason: "boom",
  pr: 36,
  since: new Date().toISOString(),
  applied: [],
};

let runsDir: string;
const closesDir = (): string => join(runsDir, "closes");

beforeEach(() => {
  runsDir = mkdtempSync(join(tmpdir(), "factory-closes-"));
});

afterEach(() => {
  try {
    chmodSync(closesDir(), 0o755);
  } catch {
    // the test did not create the folder
  }
  rmSync(runsDir, { recursive: true, force: true });
});

describe("pending closes", () => {
  it("keeps the newest progress while a stale record cannot be removed", () => {
    savePendingClose(runsDir, close);
    chmodSync(closesDir(), 0o555);
    const progressed: PendingClose = { ...close, applied: ["comment", "status"] };
    expect(() => savePendingClose(runsDir, progressed)).toThrow();

    expect(() => dropPendingClose(runsDir, task)).toThrow();
    expect(readPendingClose(runsDir, task)).toEqual(progressed);

    chmodSync(closesDir(), 0o755);
    dropPendingClose(runsDir, task);
    expect(readPendingClose(runsDir, task)).toBeNull();
  });

  it("drops a record that could only be kept in memory", () => {
    // A file where the folder goes: nothing can be written inside.
    writeFileSync(closesDir(), "");
    expect(() => savePendingClose(runsDir, close)).toThrow();
    expect(readPendingClose(runsDir, task)).toEqual(close);

    dropPendingClose(runsDir, task);

    expect(readPendingClose(runsDir, task)).toBeNull();
  });
});
