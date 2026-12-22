/** Step 0 of the dispatcher: tasks left in in-progress by a run that was cut. */
import { rmSync } from "node:fs";
import { runsDirOf } from "./agentProcess.ts";
import { fetchRunPrs } from "./github.ts";
import { comment, fetchPrLinks, linkPullRequest, setStatus } from "./kaneo.ts";
import { log, logChanged, logError } from "./output.ts";
import { escalate, returnToReady } from "./outcomes.ts";
import { newestPrUrl, prNumberFromUrl, runPrUrl } from "./review.ts";
import { isAgentRunning, readRun, runFile } from "./runs.ts";
import { AGENT_LABEL, IN_PROGRESS_STATUS, IN_REVIEW_STATUS, READY_STATUS, isAgentTask, type Task } from "./select.ts";

/**
 * The run had failed and its close was left pending because GitHub did not answer. It ends as
 * afterAgent would have ended it: with a PR, a human takes it; without one, back to to-do for a human.
 * The returned task has no `agent-task`, so this poll does not merge it.
 */
async function failedRun(
  apiKey: string,
  repoRoot: string,
  task: Task,
  runsDir: string,
  failure: string,
  url: string | null,
  links: string[],
  dryRun: boolean,
): Promise<Task> {
  const pr = url ? prNumberFromUrl(url) : null;
  const handed: Task = {
    ...task,
    status: url ? IN_REVIEW_STATUS : READY_STATUS,
    labels: task.labels.filter((label) => label !== AGENT_LABEL),
  };
  if (dryRun) {
    log(task, "info", `[dry-run] su agente había fallado, pasaría a ${handed.status} sin ${AGENT_LABEL}`);
    return handed;
  }
  if (url) {
    if (!links.includes(url)) await linkPullRequest(apiKey, task, url, `Pull request ${pr ?? ""}`.trim());
    await escalate(apiKey, repoRoot, task, pr, failure);
  } else {
    await returnToReady(apiKey, task, failure);
  }
  rmSync(runFile(runsDir, task.number), { force: true });
  return handed;
}

/**
 * A task only leaves in-progress when its agent or its dispatcher finishes. If both were cut, it
 * would hold a slot forever. Returns the task with its new status.
 */
async function recoverTask(apiKey: string, repoRoot: string, task: Task, dryRun: boolean): Promise<Task> {
  const runsDir = runsDirOf(repoRoot);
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
  if (!stuck) {
    // Leftover of a run that ended on its own terms: drop it, so it cannot move the task later.
    if (!dryRun) rmSync(runFile(runsDir, task.number), { force: true });
    return task;
  }

  const links = await fetchPrLinks(apiKey, task.id);
  const url = runPrUrl(await fetchRunPrs(repoRoot, agent.branch, newestPrUrl(links)), agent.startedAt);
  if (agent.failure) return failedRun(apiKey, repoRoot, task, runsDir, agent.failure, url, links, dryRun);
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
