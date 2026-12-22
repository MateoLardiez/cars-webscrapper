import { describe, expect, it } from "vitest";
import { decide, type Block, type Task } from "./select.ts";

const task = (number: number, status: string, labels = ["agent-task"], priority: Task["priority"] = "medium"): Task => ({
  id: `t${number}`,
  number,
  title: `Task ${number}`,
  status,
  priority,
  labels,
  agentLabelId: labels.includes("agent-task") ? `l${number}` : null,
  humanLabelId: null,
});

const none = new Set<string>();
const picked = (plan: ReturnType<typeof decide>) => plan.picks.map((pick) => `${pick.kind}:${pick.task.number}`);

describe("decide with one slot", () => {
  it("is full while an agent task is in progress", () => {
    const plan = decide([task(1, "in-progress"), task(2, "to-do")], [], none, none, 1);
    expect(picked(plan)).toEqual([]);
    expect(plan.occupied.map((t) => t.number)).toEqual([1]);
  });

  it("ignores tasks without the agent-task label", () => {
    expect(decide([task(1, "to-do", [])], [], none, none, 1)).toEqual({ picks: [], occupied: [], skipped: [] });
  });

  it("picks the highest priority, then the lowest number", () => {
    const tasks = [task(3, "to-do"), task(2, "to-do"), task(5, "to-do", ["agent-task"], "high")];
    expect(picked(decide(tasks, [], none, none, 1))).toEqual(["implement:5"]);
  });

  it("skips a task blocked by an unfinished one", () => {
    const tasks = [task(10, "in-review", []), task(11, "to-do"), task(12, "to-do")];
    const blocks: Block[] = [{ blockerId: "t10", blockedId: "t11" }];
    const plan = decide(tasks, blocks, none, none, 1);
    expect(picked(plan)).toEqual(["implement:12"]);
    expect(plan.skipped).toMatchObject([{ task: { number: 11 }, blockers: ["CW-10 (in-review)"] }]);
  });

  it("does not skip a task whose blocker is done", () => {
    const tasks = [task(10, "done", []), task(11, "to-do")];
    const blocks: Block[] = [{ blockerId: "t10", blockedId: "t11" }];
    expect(picked(decide(tasks, blocks, none, none, 1))).toEqual(["implement:11"]);
  });

  it("finishes an open PR with findings before starting a new task", () => {
    const tasks = [task(2, "to-do", ["agent-task"], "urgent"), task(7, "in-review")];
    expect(picked(decide(tasks, [], new Set(["t7"]), none, 1))).toEqual(["review:7"]);
  });

  it("leaves an in-review task alone when its PR needs nothing", () => {
    const tasks = [task(7, "in-review"), task(8, "to-do")];
    expect(picked(decide(tasks, [], none, none, 1))).toEqual(["implement:8"]);
  });

  it("counts a task waiting for Crysk in this dispatcher as occupied", () => {
    const tasks = [task(7, "in-review"), task(8, "to-do")];
    expect(picked(decide(tasks, [], none, new Set(["t7"]), 1))).toEqual([]);
  });

  it("does not pick a held task, and does not count it as occupied", () => {
    const tasks = [task(1, "to-do"), task(2, "to-do")];
    expect(picked(decide(tasks, [], none, none, 1, new Set(["t1"])))).toEqual(["implement:2"]);
  });
});

describe("decide with several slots", () => {
  it("fills the free slots, reviews first", () => {
    const tasks = [task(1, "to-do"), task(2, "to-do"), task(3, "to-do"), task(7, "in-review")];
    expect(picked(decide(tasks, [], new Set(["t7"]), none, 3))).toEqual(["review:7", "implement:1", "implement:2"]);
  });

  it("subtracts running agents from the slots and never picks them again", () => {
    const tasks = [task(1, "in-progress"), task(2, "to-do"), task(3, "to-do"), task(4, "to-do")];
    expect(picked(decide(tasks, [], none, new Set(["t1", "t2"]), 3))).toEqual(["implement:3"]);
  });

  it("does not start a task blocked by one that is running", () => {
    const tasks = [task(1, "in-progress"), task(2, "to-do")];
    const blocks: Block[] = [{ blockerId: "t1", blockedId: "t2" }];
    const plan = decide(tasks, blocks, none, new Set(["t1"]), 2);
    expect(picked(plan)).toEqual([]);
    expect(plan.skipped).toMatchObject([{ task: { number: 2 }, blockers: ["CW-1 (in-progress)"] }]);
  });
});
