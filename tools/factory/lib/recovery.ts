/** Step 0 of the dispatcher: tasks left in in-progress by a run that was cut. */
import { rmSync } from "node:fs";
import { runsDirOf } from "./agentProcess.ts";
import { fetchRunPrs } from "./github.ts";
import { comment, fetchPrLinks, linkPullRequest, removeHumanLabel, setStatus } from "./kaneo.ts";
import { log, logChanged, logError } from "./output.ts";
import { closeDone, escalate, returnToReady } from "./outcomes.ts";
import { readPendingClose } from "./pendingClose.ts";
import { newestPrUrl, prNumberFromUrl, runPrUrl, type PrSummary } from "./review.ts";
import type { RunningAgent } from "../ui/src/lib/runningAgent.ts";
import { isAgentRunning, readRun, runFile } from "./runs.ts";
import {
  AGENT_LABEL,
  DONE_STATUS,
  IN_PROGRESS_STATUS,
  IN_REVIEW_STATUS,
  READY_STATUS,
  isAgentTask,
  type Task,
} from "./select.ts";

/**
 * The run had failed and its close was left pending because GitHub did not answer. It ends as
 * afterAgent would have ended it, by the state of its PR now: merged, the task is done; open, a human
 * takes it; closed without a merge, or none, back to to-do for a human. The returned task has no
 * `agent-task`, so this poll does not merge it.
 */
async function failedRun(
  apiKey: string,
  repoRoot: string,
  task: Task,
  runsDir: string,
  failure: string,
  run: PrSummary | null,
  links: string[],
  dryRun: boolean,
): Promise<Task> {
  const found = run && run.state !== "CLOSED" ? run : null;
  const pr = found ? prNumberFromUrl(found.url) : null;
  const mergedPr = found?.state === "MERGED" ? pr : null;
  const status = mergedPr !== null ? DONE_STATUS : found ? IN_REVIEW_STATUS : READY_STATUS;
  const handed: Task = { ...task, status, labels: task.labels.filter((label) => label !== AGENT_LABEL) };
  if (dryRun) {
    log(task, "info", `[dry-run] su agente había fallado, pasaría a ${status} sin ${AGENT_LABEL}`);
    return handed;
  }
  if (found && !links.includes(found.url)) {
    await linkPullRequest(apiKey, task, found.url, `Pull request ${pr ?? ""}`.trim());
  }
  if (mergedPr !== null) {
    await closeDone(apiKey, repoRoot, task, mergedPr, `El PR #${mergedPr} se mergeó: la task pasa a ${DONE_STATUS}.`);
    await removeHumanLabel(apiKey, task);
  } else if (found) {
    await escalate(apiKey, repoRoot, task, pr, failure);
  } else {
    await returnToReady(apiKey, repoRoot, task, failure);
  }
  rmSync(runFile(runsDir, task.number), { force: true });
  return handed;
}

/** A failed run's PR, looked up now, and how the run ends. */
async function finishFailedRun(
  apiKey: string,
  repoRoot: string,
  task: Task,
  agent: RunningAgent,
  failure: string,
  dryRun: boolean,
): Promise<Task> {
  const links = await fetchPrLinks(apiKey, task.id);
  const prs = await fetchRunPrs(repoRoot, agent.branch, newestPrUrl(links));
  const url = runPrUrl(prs, agent.startedAt);
  const run = prs.find((pr) => pr.url === url) ?? null;
  return failedRun(apiKey, repoRoot, task, runsDirOf(repoRoot), failure, run, links, dryRun);
}

/**
 * A task only leaves in-progress when its agent or its dispatcher finishes. If both were cut, it
 * would hold a slot forever. Returns the task with its new status.
 */
async function recoverTask(apiKey: string, repoRoot: string, task: Task, dryRun: boolean): Promise<Task> {
  const runsDir = runsDirOf(repoRoot);
  // Its close is already decided: completePendingCloses finishes it.
  if (readPendingClose(runsDir, task)) return task;
  const stuck = isAgentTask(task) && task.status === IN_PROGRESS_STATUS;
  const agent = readRun(runsDir, task.number);
  if (agent?.taskId !== task.id) {
    // Without a record the factory did not necessarily put it there: a human may be working on it.
    if (stuck) logChanged(task, "info", `en ${IN_PROGRESS_STATUS} sin un agente registrado en runs/: si quedó colgada, movela a mano`);
    return task;
  }
  if (isAgentRunning(agent)) {
    if (stuck) logChanged(task, "wait", `el agente de una corrida anterior sigue vivo (pid ${agent.pid})`);
    return task;
  }
  // A failed run is finished here while its task still has agent-task, even if its handover was cut
  // halfway (in-review with the label still on). Dropping it there would let a later poll merge its PR.
  if (agent.failure && isAgentTask(task) && task.status !== DONE_STATUS) {
    return finishFailedRun(apiKey, repoRoot, task, agent, agent.failure, dryRun);
  }
  if (!stuck) {
    // Leftover of a run that ended on its own terms: drop it, so it cannot move the task later.
    if (!dryRun) rmSync(runFile(runsDir, task.number), { force: true });
    return task;
  }

  const links = await fetchPrLinks(apiKey, task.id);
  const url = runPrUrl(await fetchRunPrs(repoRoot, agent.branch, newestPrUrl(links)), agent.startedAt);
  const status = url ? IN_REVIEW_STATUS : READY_STATUS;
  if (dryRun) {
    log(task, "info", `[dry-run] su agente se cortó, pasaría a ${status}`);
    return { ...task, status };
  }
  if (url && !links.includes(url)) {
    await linkPullRequest(apiKey, task, url, "Pull request");
  }
  await setStatus(apiKey, task, status);
  await comment(apiKey, task, `La corrida del agente se cortó sin cerrar la task: el dispatcher la pasó a ${status}.`);
  rmSync(runFile(runsDir, task.number), { force: true });
  log(task, "wait", `su agente se cortó: pasa a ${status}`);
  return { ...task, status };
}

/** Step 0. A task that cannot be recovered now stays as it is and is tried again on the next poll. */
export async function recoverOrphans(
  apiKey: string,
  repoRoot: string,
  tasks: Task[],
  dryRun: boolean,
  inFlight: ReadonlyMap<string, unknown>,
): Promise<Task[]> {
  const recovered: Task[] = [];
  for (const task of tasks) {
    if (inFlight.has(task.id)) {
      recovered.push(task);
      continue;
    }
    try {
      recovered.push(await recoverTask(apiKey, repoRoot, task, dryRun));
    } catch (error) {
      logError(task, "no pude recuperarla", error);
      recovered.push(task);
    }
  }
  return recovered;
}
