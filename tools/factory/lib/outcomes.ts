/** What happens to a task once its agent ran: merge, close, escalate to a human or requeue. */
import { rmSync } from "node:fs";
import { removeWorktree, runsDirOf } from "./agentProcess.ts";
import { ciChecks, type ChecksOutcome } from "./checks.ts";
import { cryskStatus, findOpenPr, prMergeable } from "./github.ts";
import {
  addHumanLabel,
  comment,
  fetchTaskStatus,
  hasComment,
  linkPullRequest,
  removeAgentLabel,
  setStatus,
} from "./kaneo.ts";
import { log, logChanged, logError } from "./output.ts";
import { dropPendingClose, readPendingClose, savePendingClose, type CloseWrite, type PendingClose } from "./pendingClose.ts";
import { needsHumanMerge } from "./profiles.ts";
import { decideReview, prNumberFromUrl, type ReviewAction } from "./review.ts";
import { readRun, runFile } from "./runs.ts";
import { AGENT_LABEL, DONE_STATUS, IN_PROGRESS_STATUS, IN_REVIEW_STATUS, READY_STATUS, type Task } from "./select.ts";
import { run } from "./shell.ts";

/** The PR was merged (by us or by hand): the task is done and its worktree goes away. */
export async function closeDone(apiKey: string, repoRoot: string, task: Task, pr: number, how: string): Promise<void> {
  await removeWorktree(repoRoot, task);
  await setStatus(apiKey, task, DONE_STATUS);
  await comment(apiKey, task, how);
  log(task, "ok", `PR #${pr} mergeado, la task pasó a ${DONE_STATUS}`);
}

async function notifyDesktop(repoRoot: string, task: Task, reason: string): Promise<void> {
  const notify = await run("notify-send", ["--urgency=critical", `Factory: CW-${task.number} necesita revisión`, reason], repoRoot).catch(
    (error: unknown) => ({ code: 1, stdout: "", stderr: String(error) }),
  );
  if (notify.code !== 0) logError(task, `notify-send falló: ${notify.stderr.trim()}`);
}

function closeComment({ kind, reason, pr }: PendingClose): string {
  if (kind === "return") {
    return (
      `Necesita humano: ${reason}. El dispatcher la dejó en ${READY_STATUS} y le sacó el label ` +
      `\`${AGENT_LABEL}\`. Para reintentar con el agente, volvé a ponérselo.`
    );
  }
  const prText = pr ? ` PR #${pr}.` : "";
  return (
    `Necesita revisión humana: ${reason}.${prText} El dispatcher no mergeó, dejó la task en ` +
    `${IN_REVIEW_STATUS} y le sacó \`${AGENT_LABEL}\`. Para que un agente la retome, volvé a ponérselo.`
  );
}

/** A desktop notification and a mention on the PR. Never throws: the close is already done. */
async function sendNotices(repoRoot: string, task: Task, pr: number | null, reason: string): Promise<void> {
  await notifyDesktop(repoRoot, task, reason);
  if (!pr) return;
  try {
    const user =
      process.env.FACTORY_NOTIFY_GITHUB_USER ??
      (await run("gh", ["repo", "view", "--json", "owner", "--jq", ".owner.login"], repoRoot)).stdout.trim();
    const mention = user ? `@${user} ` : "";
    const body = `${mention}la factory no pudo cerrar este PR sola: ${reason}. Necesita revisión humana.`;
    const posted = await run("gh", ["pr", "comment", String(pr), "--body", body], repoRoot);
    if (posted.code !== 0) logError(task, `no se pudo comentar el PR #${pr}: ${posted.stderr.trim()}`);
  } catch (error) {
    logError(task, `no se pudo comentar el PR #${pr}`, error);
  }
}

/**
 * The Kaneo writes of a close, then its notices. Every write runs even if another fails. What worked is
 * recorded, so a retry only repeats the rest. The record is dropped only once everything is done.
 */
async function applyClose(apiKey: string, repoRoot: string, task: Task, close: PendingClose, isRetry: boolean): Promise<void> {
  const { kind, reason, pr } = close;
  const content = closeComment(close);
  const postComment = async (): Promise<void> => {
    // A minute of margin between this clock and Kaneo's.
    if (isRetry && (await hasComment(apiKey, task, content, Date.parse(close.since) - 60_000))) return;
    await comment(apiKey, task, content);
  };
  type KaneoWrite = Exclude<CloseWrite, "notices">;
  const writes: Record<KaneoWrite, () => Promise<void>> = {
    comment: postComment,
    status: () => setStatus(apiKey, task, kind === "escalate" ? IN_REVIEW_STATUS : READY_STATUS),
    humanLabel: () => addHumanLabel(apiKey, task),
    agentLabel: () => removeAgentLabel(apiKey, task),
  };
  // In review the human label goes first: a cut between the two leaves the task labeled.
  const order: KaneoWrite[] =
    kind === "escalate" ? ["comment", "status", "humanLabel", "agentLabel"] : ["comment", "status", "agentLabel", "humanLabel"];

  const applied = [...close.applied];
  // Saved after each step and not at the end: the dispatcher may stop before they are all done.
  const done = (name: CloseWrite): void => {
    applied.push(name);
    try {
      savePendingClose(runsDirOf(repoRoot), { ...close, applied });
    } catch (error) {
      logError(task, "no pude guardar el avance del cierre pendiente", error);
    }
  };
  const errors: unknown[] = [];
  for (const name of order) {
    if (applied.includes(name)) continue;
    try {
      await writes[name]();
    } catch (error) {
      errors.push(error);
      continue;
    }
    done(name);
  }
  if (errors.length > 0) throw errors[0];

  // Recorded like a write: if the record cannot be dropped, the notices are not sent again.
  if (!applied.includes("notices")) {
    log(task, "fail", `necesita ${kind === "return" ? "humano" : "revisión humana"}: ${reason}`);
    if (kind === "escalate") await sendNotices(repoRoot, task, pr, reason);
    done("notices");
  }
  dropPendingClose(runsDirOf(repoRoot), task);
}

/** Records the close before its first write, so a later poll finishes it if it fails halfway. */
async function startClose(
  apiKey: string,
  repoRoot: string,
  task: Task,
  what: Pick<PendingClose, "kind" | "reason" | "pr">,
): Promise<void> {
  const close: PendingClose = {
    ...what,
    taskId: task.id,
    taskNumber: task.number,
    since: new Date().toISOString(),
    applied: [],
  };
  try {
    savePendingClose(runsDirOf(repoRoot), close);
  } catch (error) {
    logError(task, "no pude guardar el cierre pendiente", error);
    await notifyDesktop(repoRoot, task, `no puedo escribir en runs/: ${close.reason}`);
  }
  await applyClose(apiKey, repoRoot, task, close, false);
}

/**
 * Escalates to a human: comment in Kaneo, task stays in in-review without `agent-task` (so no agent
 * takes it again), desktop notification and a mention on the PR.
 */
export async function escalate(apiKey: string, repoRoot: string, task: Task, pr: number | null, reason: string): Promise<void> {
  await startClose(apiKey, repoRoot, task, { kind: "escalate", reason, pr });
}

/**
 * Finishes the closes that failed halfway. A task someone moved to done is left as it is. True if any
 * task changed, so the caller reads the tasks again.
 */
export async function completePendingCloses(
  apiKey: string,
  repoRoot: string,
  tasks: Task[],
  dryRun: boolean,
  inFlight: ReadonlyMap<string, unknown>,
): Promise<boolean> {
  const runsDir = runsDirOf(repoRoot);
  let changed = false;
  for (const task of tasks) {
    const close = inFlight.has(task.id) ? null : readPendingClose(runsDir, task);
    if (!close) continue;
    if (dryRun) {
      log(task, "info", "[dry-run] completaría su cierre pendiente");
      continue;
    }
    // Set before trying: a close that fails halfway has changed the task too, and the list read before
    // it must not be used to merge or to pick.
    changed = true;
    try {
      if (task.status === DONE_STATUS) dropPendingClose(runsDir, task);
      else await applyClose(apiKey, repoRoot, task, close, true);
      // The run this close ended has nothing left to recover.
      rmSync(runFile(runsDir, task.number), { force: true });
    } catch (error) {
      logError(task, "no pude completar su cierre, sigue pendiente", error);
    }
  }
  return changed;
}

/**
 * The run failed and that could not be written to runs/, so no later poll would know it. A human takes
 * the task now, and nothing is merged.
 */
export async function handOverUnrecorded(
  apiKey: string,
  repoRoot: string,
  task: Task,
  branch: string,
  reportedUrl: string | null,
  isNewPr: boolean,
  failure: string,
): Promise<void> {
  let reason = `${failure}, y no pude guardarlo en runs/`;
  await notifyDesktop(repoRoot, task, reason);
  let url = reportedUrl;
  if (!url) {
    try {
      url = await findOpenPr(repoRoot, branch);
    } catch (error) {
      // Unknown is not "there is no PR": whoever takes the task must look.
      logError(task, "no pude buscar un PR en su rama", error);
      reason += `. Además \`gh\` falló y no sé si la rama \`${branch}\` tiene un PR abierto: revisalo a mano`;
    }
  }
  const pr = url ? prNumberFromUrl(url) : null;
  if (url && isNewPr) {
    await linkPullRequest(apiKey, task, url, `Pull request ${pr ?? ""}`.trim()).catch((error: unknown) => {
      logError(task, "no pude vincular su PR", error);
    });
  }
  if (pr === null) await returnToReady(apiKey, repoRoot, task, reason);
  else await escalate(apiKey, repoRoot, task, pr, reason);
}

export interface MergeOptions {
  /** An agent may still be sent to fix a conflict or a failed check. If not, a human is called. */
  canSendAgent: boolean;
  /** Wait here for running checks, instead of leaving the PR for a later poll. */
  waitForChecks: boolean;
}

/**
 * `needs-agent`: the PR has a conflict or a failed check an agent can fix. `settled`: nothing for the
 * caller to do (merged, escalated, or left in review for a later poll).
 */
export type MergeResult = "needs-agent" | "settled";

/**
 * Squash-merges the PR, deletes its branch and closes the task, only if its CI checks passed. A
 * conflict with main (another agent's PR got merged first) or a failed check asks for an agent once;
 * everything else that stops the merge escalates.
 */
async function mergePr(
  apiKey: string,
  repoRoot: string,
  task: Task,
  pr: number,
  openSuggestions: string[],
  { canSendAgent, waitForChecks }: MergeOptions,
): Promise<MergeResult> {
  const giveUp = async (reason: string): Promise<MergeResult> => {
    await escalate(apiKey, repoRoot, task, pr, reason);
    return "settled";
  };

  const files = await run("gh", ["pr", "diff", String(pr), "--name-only"], repoRoot);
  if (files.code !== 0 || needsHumanMerge(files.stdout.split("\n").filter(Boolean))) {
    const why = files.code !== 0 ? "no pude leer qué archivos cambia" : "cambia `.github/` o `tools/factory/`";
    return giveUp(`el PR ${why}: lo mergea un humano`);
  }
  if (canSendAgent && (await prMergeable(repoRoot, pr)) === "CONFLICTING") {
    log(task, "wait", `el PR #${pr} tiene conflictos con main: un agente lo va a actualizar`);
    return "needs-agent";
  }

  if (waitForChecks) log(task, "wait", `revisando los checks de CI del PR #${pr}`);
  let checks: ChecksOutcome;
  try {
    checks = await ciChecks(repoRoot, pr, waitForChecks);
  } catch (error) {
    logError(task, `no pude leer los checks del PR #${pr}`, error);
    return giveUp("no pude leer los checks de CI del PR");
  }
  const { head, verdict } = checks;
  switch (verdict.kind) {
    case "none":
      return giveUp("el PR no tiene checks de CI");
    case "running":
      logChanged(task, "wait", `PR #${pr}: esperando los checks de CI (${verdict.names.join(", ")})`);
      return "settled";
    case "timeout":
      return giveUp(`los checks de CI no terminaron a tiempo (${verdict.names.join(", ")})`);
    case "failed":
      if (!canSendAgent) return giveUp(`fallan checks de CI (${verdict.names.join(", ")})`);
      // logChanged: with every slot taken, this is reached again on each poll.
      logChanged(task, "wait", `PR #${pr}: fallan checks de CI (${verdict.names.join(", ")}), un agente los va a corregir`);
      return "needs-agent";
    case "passed":
      break;
  }

  // The branch is checked out in the worktree, and git refuses to delete a branch in use.
  await removeWorktree(repoRoot, task);
  // Only the commit whose checks were read: a later push makes the merge fail.
  const merged = await run("gh", ["pr", "merge", String(pr), "--squash", "--delete-branch", "--match-head-commit", head], repoRoot);
  if (merged.code !== 0) return giveUp(`el merge falló (${merged.stderr.trim().slice(-200)})`);
  const pending =
    openSuggestions.length > 0
      ? ` Quedaron sin responder hallazgos menores que no bloquean: ${openSuggestions.join(", ")}.`
      : "";
  await closeDone(
    apiKey,
    repoRoot,
    task,
    pr,
    `Mergeado por el dispatcher: los checks de CI pasaron y la revisión de Crysk no dejó hallazgos bloqueantes (PR #${pr}).${pending}`,
  );
  return "settled";
}

export async function applyReviewAction(
  apiKey: string,
  repoRoot: string,
  task: Task,
  pr: number,
  action: ReviewAction,
  options: MergeOptions,
): Promise<MergeResult> {
  switch (action.kind) {
    case "merge":
      return mergePr(apiKey, repoRoot, task, pr, action.openSuggestions, options);
    case "escalate":
      await escalate(apiKey, repoRoot, task, pr, action.reason);
      return "settled";
    case "wait":
    case "fix":
      return "settled"; // handled by the caller
  }
}

/** Old safety net: no PR at all. The task goes back to to-do without `agent-task`. */
export async function returnToReady(apiKey: string, repoRoot: string, task: Task, reason: string): Promise<void> {
  await startClose(apiKey, repoRoot, task, { kind: "return", reason, pr: null });
}

/**
 * `deferred`: the task could not be settled and is waiting in in-progress. Its run file must stay, so
 * that a later poll recovers it (recovery.ts).
 */
export type RunOutcome = "settled" | "deferred";

/**
 * The run's PR: the reported one, or the open one of its branch. `deferred` if GitHub does not answer:
 * "there is no PR" is then unknown, so the task is moved to in-progress and nothing else is decided.
 */
async function runPr(
  apiKey: string,
  repoRoot: string,
  task: Task,
  branch: string,
  reportedUrl: string | null,
): Promise<{ url: string | null } | "deferred"> {
  if (reportedUrl) return { url: reportedUrl };
  try {
    return { url: await findOpenPr(repoRoot, branch) };
  } catch (error) {
    // No run file: the agent never started, so it opened no PR. Waiting would not work either: nothing
    // recovers it from in-progress, and left in to-do it would be picked again at once.
    if (readRun(runsDirOf(repoRoot), task.number)?.taskId !== task.id) {
      // An earlier round's PR may still be open on the branch, so whoever takes the task must know.
      logError(task, "no pude buscar un PR en su rama", error);
      await comment(apiKey, task, `No pude consultar si la rama \`${branch}\` tiene un PR abierto porque \`gh\` falló. Revisalo a mano.`);
      return { url: null };
    }
    logError(task, `no pude buscar su PR, queda en ${IN_PROGRESS_STATUS} para el próximo poll`, error);
    await setStatus(apiKey, task, IN_PROGRESS_STATUS);
    return "deferred";
  }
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
  branch: string,
  reportedPrUrl: string | null,
  isNewPr: boolean,
  failure: string | null,
): Promise<RunOutcome> {
  // An agent that was cut, or did not end with `PR_URL:`, may still have opened the PR.
  const found = await runPr(apiKey, repoRoot, task, branch, reportedPrUrl);
  if (found === "deferred") return "deferred";
  const prUrl = found.url;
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
    await returnToReady(apiKey, repoRoot, task, reason);
    return "settled";
  }

  if (failure) {
    await escalate(apiKey, repoRoot, task, pr, failure);
    return "settled";
  }
  log(task, "wait", `esperando a Crysk en el PR #${pr}`);
  const action = decideReview(await cryskStatus(repoRoot, pr, true), true);
  // A conflict or a failed check right after implementing gets one agent run; after that, it escalates.
  const result = await applyReviewAction(apiKey, repoRoot, task, pr, action, { canSendAgent: isNewPr, waitForChecks: true });
  // The next poll only looks at tasks in review, and the agent may not have moved it there.
  if (result === "needs-agent") await setStatus(apiKey, task, IN_REVIEW_STATUS);
  return "settled";
}

/**
 * Claude's usage limit cut the run: not a reason to call a human. The task keeps `agent-task` and goes
 * back to the queue, in-review if its branch has a PR (the next poll settles it) or to-do if not
 * (the next agent reuses the worktree and what the previous one left there).
 */
export async function requeueAfterUsageLimit(apiKey: string, repoRoot: string, task: Task, branch: string, knownPrUrl: string | null, isNewPr: boolean): Promise<RunOutcome> {
  const found = await runPr(apiKey, repoRoot, task, branch, knownPrUrl);
  if (found === "deferred") return "deferred";
  const prUrl = found.url;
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
  return "settled";
}
