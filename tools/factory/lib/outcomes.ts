/** What happens to a task once its agent ran: merge, close, escalate to a human or requeue. */
import { removeWorktree } from "./agentProcess.ts";
import { cryskStatus, findOpenPr, prMergeable } from "./github.ts";
import {
  addHumanLabel,
  comment,
  fetchTaskStatus,
  linkPullRequest,
  removeAgentLabel,
  setStatus,
} from "./kaneo.ts";
import { log, logError } from "./output.ts";
import { needsHumanMerge } from "./profiles.ts";
import { decideReview, prNumberFromUrl, type ReviewAction } from "./review.ts";
import { AGENT_LABEL, DONE_STATUS, IN_REVIEW_STATUS, READY_STATUS, type Task } from "./select.ts";
import { run } from "./shell.ts";

/** The PR was merged (by us or by hand): the task is done and its worktree goes away. */
export async function closeDone(apiKey: string, repoRoot: string, task: Task, pr: number, how: string): Promise<void> {
  await removeWorktree(repoRoot, task);
  await setStatus(apiKey, task, DONE_STATUS);
  await comment(apiKey, task, how);
  log(task, "ok", `PR #${pr} mergeado, la task pasó a ${DONE_STATUS}`);
}

/**
 * Escalates to a human: comment in Kaneo, task stays in in-review without `agent-task` (so no agent
 * takes it again), desktop notification and a mention on the PR.
 */
async function escalate(apiKey: string, repoRoot: string, task: Task, pr: number | null, reason: string): Promise<void> {
  const prText = pr ? ` PR #${pr}.` : "";
  await comment(
    apiKey,
    task,
    `Necesita revisión humana: ${reason}.${prText} El dispatcher no mergeó, dejó la task en ` +
      `${IN_REVIEW_STATUS} y le sacó \`${AGENT_LABEL}\`. Para que un agente la retome, volvé a ponérselo.`,
  );
  await setStatus(apiKey, task, IN_REVIEW_STATUS);
  await removeAgentLabel(apiKey, task);
  await addHumanLabel(apiKey, task);
  log(task, "fail", `necesita revisión humana: ${reason}`);

  const notify = await run("notify-send", ["--urgency=critical", `Factory: CW-${task.number} necesita revisión`, reason], repoRoot).catch(
    (error: unknown) => ({ code: 1, stdout: "", stderr: String(error) }),
  );
  if (notify.code !== 0) logError(task, `notify-send falló: ${notify.stderr.trim()}`);

  if (pr) {
    const user =
      process.env.FACTORY_NOTIFY_GITHUB_USER ??
      (await run("gh", ["repo", "view", "--json", "owner", "--jq", ".owner.login"], repoRoot)).stdout.trim();
    const mention = user ? `@${user} ` : "";
    const body = `${mention}la factory no pudo cerrar este PR sola: ${reason}. Necesita revisión humana.`;
    const posted = await run("gh", ["pr", "comment", String(pr), "--body", body], repoRoot);
    if (posted.code !== 0) logError(task, `no se pudo comentar el PR #${pr}: ${posted.stderr.trim()}`);
  }
}

/**
 * Squash-merges the PR, deletes its branch and closes the task. A failed merge escalates, except a
 * conflict with main on a first attempt: then the task stays in review and the next poll sends an
 * agent to merge main into the branch (another agent's PR got merged first).
 */
async function mergePr(
  apiKey: string,
  repoRoot: string,
  task: Task,
  pr: number,
  openSuggestions: string[],
  conflictRetry: boolean,
): Promise<void> {
  const files = await run("gh", ["pr", "diff", String(pr), "--name-only"], repoRoot);
  if (files.code !== 0 || needsHumanMerge(files.stdout.split("\n").filter(Boolean))) {
    const why = files.code !== 0 ? "no pude leer qué archivos cambia" : "cambia `.github/` o `tools/factory/`";
    await escalate(apiKey, repoRoot, task, pr, `el PR ${why}: lo mergea un humano`);
    return;
  }
  if (conflictRetry && (await prMergeable(repoRoot, pr)) === "CONFLICTING") {
    log(task, "wait", `el PR #${pr} tiene conflictos con main: un agente lo va a actualizar`);
    return;
  }
  // The branch is checked out in the worktree, and git refuses to delete a branch in use.
  await removeWorktree(repoRoot, task);
  const merged = await run("gh", ["pr", "merge", String(pr), "--squash", "--delete-branch"], repoRoot);
  if (merged.code !== 0) {
    await escalate(apiKey, repoRoot, task, pr, `el merge falló (${merged.stderr.trim().slice(-200)})`);
    return;
  }
  const pending =
    openSuggestions.length > 0
      ? ` Quedaron sin responder hallazgos menores que no bloquean: ${openSuggestions.join(", ")}.`
      : "";
  await closeDone(apiKey, repoRoot, task, pr, `Mergeado por el dispatcher: la revisión de Crysk no dejó hallazgos bloqueantes (PR #${pr}).${pending}`);
}

export async function applyReviewAction(
  apiKey: string,
  repoRoot: string,
  task: Task,
  pr: number,
  action: ReviewAction,
  conflictRetry: boolean,
): Promise<void> {
  switch (action.kind) {
    case "merge":
      await mergePr(apiKey, repoRoot, task, pr, action.openSuggestions, conflictRetry);
      break;
    case "escalate":
      await escalate(apiKey, repoRoot, task, pr, action.reason);
      break;
    case "wait":
    case "fix":
      break; // handled by the caller
  }
}

/** Old safety net: no PR at all. The task goes back to to-do without `agent-task`. */
async function returnToReady(apiKey: string, task: Task, reason: string): Promise<void> {
  await comment(
    apiKey,
    task,
    `Necesita humano: ${reason}. El dispatcher la dejó en ${READY_STATUS} y le sacó el label ` +
      `\`${AGENT_LABEL}\`. Para reintentar con el agente, volvé a ponérselo.`,
  );
  await setStatus(apiKey, task, READY_STATUS);
  await removeAgentLabel(apiKey, task);
  await addHumanLabel(apiKey, task);
  log(task, "fail", `necesita humano: ${reason}`);
}

/**
 * Runs after every agent run, whatever happened.
 * - No PR: back to to-do without `agent-task` (the agent stopped or crashed before opening one).
 * - PR: wait for Crysk to settle, then merge or escalate. The agent already ran its loop.
 */
export async function afterAgent(
  apiKey: string,
  repoRoot: string,
  task: Task,
  prUrl: string | null,
  isNewPr: boolean,
  failure: string | null,
): Promise<void> {
  const pr = prUrl ? prNumberFromUrl(prUrl) : null;
  if (prUrl && isNewPr) {
    await linkPullRequest(apiKey, task, prUrl, `Pull request ${pr ?? ""}`.trim());
    log(task, "ok", `PR abierto: ${prUrl}`);
  }

  if (pr === null) {
    const status = await fetchTaskStatus(apiKey, task.id);
    const reason =
      failure ??
      (status === READY_STATUS
        ? "el agente frenó y devolvió la task (ver sus comentarios)"
        : `el agente terminó con la task en ${status} y sin PR`);
    await returnToReady(apiKey, task, reason);
    return;
  }

  if (failure) {
    await escalate(apiKey, repoRoot, task, pr, failure);
    return;
  }
  log(task, "wait", `esperando a Crysk en el PR #${pr}`);
  const action = decideReview(await cryskStatus(repoRoot, pr, true), true);
  // A conflict right after implementing gets one agent run to fix it; after that run, it escalates.
  await applyReviewAction(apiKey, repoRoot, task, pr, action, isNewPr);
}

/**
 * Claude's usage limit cut the run: not a reason to call a human. The task keeps `agent-task` and goes
 * back to the queue, in-review if its branch has a PR (the next poll settles it) or to-do if not
 * (the next agent reuses the worktree and what the previous one left there).
 */
export async function requeueAfterUsageLimit(apiKey: string, repoRoot: string, task: Task, branch: string, knownPrUrl: string | null, isNewPr: boolean): Promise<void> {
  const prUrl = knownPrUrl ?? (await findOpenPr(repoRoot, branch));
  const pr = prUrl ? prNumberFromUrl(prUrl) : null;
  if (prUrl && isNewPr) {
    await linkPullRequest(apiKey, task, prUrl, `Pull request ${pr ?? ""}`.trim());
  }
  const status = prUrl ? IN_REVIEW_STATUS : READY_STATUS;
  await setStatus(apiKey, task, status);
  await comment(
    apiKey,
    task,
    `El agente se cortó por el límite de uso de Claude. La task vuelve a ${status}${pr ? ` con el PR #${pr}` : ""} ` +
      "y un agente la retoma cuando se renueve el límite.",
  );
  log(task, "wait", `límite de uso: vuelve a ${status}${pr ? ` (PR #${pr})` : ""}`);
}
