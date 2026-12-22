/**
 * Pure task selection for the dispatcher: which Kaneo task the next agent works on.
 * No I/O here, so the rules are easy to test.
 */

export const AGENT_LABEL = "agent-task";
/** Put on every task the factory hands to a human; removed when an agent takes the task again. */
export const HUMAN_LABEL = "human-revision";
export const READY_STATUS = "to-do";
export const IN_PROGRESS_STATUS = "in-progress";
export const IN_REVIEW_STATUS = "in-review";
export const DONE_STATUS = "done";

export const PRIORITY_ORDER = ["urgent", "high", "medium", "low", "no-priority"] as const;
export type Priority = (typeof PRIORITY_ORDER)[number];

export interface Task {
  id: string;
  number: number;
  title: string;
  status: string;
  priority: Priority;
  labels: string[];
  /** Id of this task's own copy of the `agent-task` label (Kaneo copies labels per task). */
  agentLabelId: string | null;
  /** Id of this task's copy of the `human-revision` label, if it has one. */
  humanLabelId: string | null;
}

/** `blockerId` must be done before `blockedId` can be picked. */
export interface Block {
  blockerId: string;
  blockedId: string;
}

export interface Skipped {
  task: Task;
  /** Human-readable names of the unfinished blockers, e.g. "CW-10 (to-do)". */
  blockers: string[];
}

export interface Pick {
  /** review: the task already has a PR with findings or conflicts to fix. implement: a new task. */
  kind: "review" | "implement";
  task: Task;
}

export interface Plan {
  /** Agents to launch now, at most the free slots. */
  picks: Pick[];
  /** Agent tasks taking a slot: running in this dispatcher, or in progress from a previous run. */
  occupied: Task[];
  skipped: Skipped[];
}

export function isAgentTask(task: Task): boolean {
  return task.labels.includes(AGENT_LABEL);
}

function byPriorityThenNumber(a: Task, b: Task): number {
  const priorityDiff = PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority);
  return priorityDiff !== 0 ? priorityDiff : a.number - b.number;
}

/** Names of the tasks that block `task` and are not done. A blocker we cannot find counts as unfinished. */
function unfinishedBlockers(task: Task, blocks: Block[], tasksById: Map<string, Task>): string[] {
  return blocks
    .filter((block) => block.blockedId === task.id)
    .flatMap((block) => {
      const blocker = tasksById.get(block.blockerId);
      if (!blocker) return [`${block.blockerId} (no encontrada)`];
      return blocker.status === DONE_STATUS ? [] : [`CW-${blocker.number} (${blocker.status})`];
    });
}

/**
 * Fills up to `maxAgents` slots. Finishing open PRs comes before starting new tasks.
 * @param needsFix ids of in-review agent tasks whose PR has findings or conflicts the agent should fix.
 * @param inFlight ids of the tasks this dispatcher is already working on (agent running or waiting for Crysk).
 * @param held ids of tasks no agent may take yet. Holding one takes no slot by itself: one in in-progress still does.
 */
export function decide(
  tasks: Task[],
  blocks: Block[],
  needsFix: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
  maxAgents: number,
  held: ReadonlySet<string> = new Set(),
): Plan {
  // An agent task in progress that is not ours (e.g. left by a killed dispatcher) still takes a slot.
  const occupied = tasks.filter((task) => inFlight.has(task.id) || (isAgentTask(task) && task.status === IN_PROGRESS_STATUS));
  let free = maxAgents - new Set([...inFlight, ...occupied.map((task) => task.id)]).size;
  const picks: Pick[] = [];
  const available = (task: Task): boolean => isAgentTask(task) && !inFlight.has(task.id) && !held.has(task.id);

  const toReview = tasks
    .filter((task) => available(task) && task.status === IN_REVIEW_STATUS && needsFix.has(task.id))
    .sort(byPriorityThenNumber);
  for (const task of toReview) {
    if (free <= 0) break;
    picks.push({ kind: "review", task });
    free--;
  }

  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const candidates = tasks.filter((task) => available(task) && task.status === READY_STATUS).sort(byPriorityThenNumber);
  const skipped: Skipped[] = [];
  for (const task of candidates) {
    if (free <= 0) break;
    const blockers = unfinishedBlockers(task, blocks, tasksById);
    if (blockers.length > 0) {
      skipped.push({ task, blockers });
      continue;
    }
    picks.push({ kind: "implement", task });
    free--;
  }
  return { picks, occupied, skipped };
}
