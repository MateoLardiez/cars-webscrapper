import { describe, expect, it } from "vitest";
import { formatLine, formatStatus } from "./log.ts";

const at = (h: number, m: number): Date => new Date(2026, 11, 3, h, m);

describe("formatLine", () => {
  it("prints the time, the task and the mark", () => {
    expect(formatLine(at(15, 8), 40, "start", "implementando (frontend)")).toBe("15:08 CW-40  ▶ implementando (frontend)");
  });

  it("keeps the columns aligned without a task", () => {
    expect(formatLine(at(9, 30), null, "info", "nada para tomar")).toBe("09:30        · nada para tomar");
  });
});

describe("formatStatus", () => {
  it("lists running tasks with their minutes and the counts", () => {
    const line = formatStatus(at(15, 40), {
      running: [
        { taskNumber: 37, startedAt: at(15, 28) },
        { taskNumber: 38, startedAt: at(15, 35) },
      ],
      waitingHuman: 4,
      queued: 3,
    });
    expect(line).toBe("en curso: CW-37 (12m), CW-38 (5m) · esperan humano: 4 · en cola: 3");
  });

  it("says when nothing is running", () => {
    expect(formatStatus(at(15, 0), { running: [], waitingHuman: 0, queued: 0 })).toBe(
      "en curso: ninguna · esperan humano: 0 · en cola: 0",
    );
  });
});
