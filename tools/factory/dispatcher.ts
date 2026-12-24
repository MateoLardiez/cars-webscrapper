/**
 * Dispatcher of the software factory.
 *
 * Each run (once, or every --interval seconds):
 * First, handovers to a human that failed halfway (runs/closes/) are finished. Until then their task
 * gets no agent and its PR is not merged.
 * 0. Agent tasks left in `in-progress` by a run that was cut (suspend, power loss, second Ctrl+C):
 *    if the agent recorded in runs/ is gone, back to `in-review` (it has a PR) or `to-do`.
 * 1. Pull requests of agent tasks in `in-review` (with `agent-task`):
 *    - merged by hand: the task moves to `done` (also for tasks handed to a human, `human-revision`;
 *      nothing else is done with those);
 *    - Crysk loop closed with no blocking finding and CI checks passed: squash-merge, task to `done`
 *      (running checks get 15 minutes; no checks, or unreadable ones, escalate);
 *    - findings, conflicts or failed checks to fix: an agent takes the PR (step 2).
 * 2. One agent at a time (`claude -p`, prompt in agent-prompt.md). Open PRs with findings come
 *    first; otherwise the next `to-do` task with `agent-task` not blocked by an unfinished task.
 *    The agent implements the task, opens the PR and answers Crysk's review until it closes.
 * 3. After the agent, deterministic code decides: merge, or escalate to a human (Kaneo comment,
 *    desktop notification and a GitHub mention) when blocking findings or failed checks remain.
 *
 * The pieces live in lib/: kaneo.ts (REST client), github.ts (gh and crysk), agentProcess.ts
 * (launching the agent), outcomes.ts (merge, escalate, requeue), recovery.ts (step 0).
 * This file keeps the arguments, the shutdown handling, the poll and the loop.
 *
 * Shutdown: the first Ctrl+C (or SIGTERM) takes no new task and lets the running work finish. The
 * second one (at least 1 second later) sends SIGTERM to every child group, waits 2 seconds, sends
 * SIGKILL and exits with 130.
 * The tasks cut this way stay in `in-progress` with their run file, for step 0 of the next run.
 *
 * Usage:
 *   npx tsx tools/factory/dispatcher.ts                 # run once and exit
 *   npx tsx tools/factory/dispatcher.ts --interval 90   # run every 90 seconds
 *   npx tsx tools/factory/dispatcher.ts --dry-run       # print only, change nothing
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import {
  planAgentRun,
  registerRunningAgent,
  runAgent,
  runsDirOf,
  slugify,
  worktreesDirOf,
  writeAgentLog,
  type AgentRun,
} from "./lib/agentProcess.ts";
import { factoryEnv } from "./lib/factoryEnv.ts";
import { cryskStatus, findOpenPr, prMergeable, prState } from "./lib/github.ts";
import {
  fetchAllTasks,
  fetchBlocks,
  fetchPrLinks,
  linkPullRequest,
  removeHumanLabel,
} from "./lib/kaneo.ts";
import { formatLine, formatStatus, hhmm } from "./lib/log.ts";
import { forgetMessage, log, logChanged, logError } from "./lib/output.ts";
import {
  afterAgent,
  applyReviewAction,
  closeDone,
  completePendingCloses,
  handOverUnrecorded,
  requeueAfterUsageLimit,
} from "./lib/outcomes.ts";
import { readPendingClose } from "./lib/pendingClose.ts";
import { isArea } from "./lib/profiles.ts";
import { recoverOrphans } from "./lib/recovery.ts";
import { decideReview, newestPrUrl, prNumberFromUrl, type ReviewAction } from "./lib/review.ts";
import { hasPendingFailure, recordRunFailure, runFile } from "./lib/runs.ts";
import {
  AGENT_LABEL,
  DONE_STATUS,
  HUMAN_LABEL,
  IN_PROGRESS_STATUS,
  IN_REVIEW_STATUS,
  READY_STATUS,
  decide,
  isAgentTask,
  type Task,
} from "./lib/select.ts";
import { childGroups, killGroupsBeforeExit, setChildEnv } from "./lib/shell.ts";
import { CRYSK, PLAYWRIGHT_MCP } from "./lib/versions.ts";

const ENV_FILE = join(homedir(), ".config", "factory", "kaneo.env");
const GITHUB_ENV_FILE = join(homedir(), ".config", "factory", "github.env");

/** After Claude's usage limit, no agent is launched for this long (then one try shows if it reset). */
const USAGE_LIMIT_PAUSE_MS = 15 * 60 * 1000;

// ---------- graceful shutdown ----------

let stopping = false;
let stoppingSince = 0;
/** Under `npx tsx`, npm and tsx forward a Ctrl+C the terminal already sent: repeats this close are the same one. */
const REPEAT_SIGNAL_MS = 1000;
let wakeUp: (() => void) | null = null;
let wakeRequested = false;

/** No agent is launched before this time (Claude's usage limit was hit). */
let pausedUntil = 0;

/** Tasks this dispatcher is working on (agent running or waiting for Crysk), by task id. */
const inFlight = new Map<string, Promise<void>>();
/** When each in-flight task started, for the status line. */
const startedAt = new Map<string, { taskNumber: number; startedAt: Date }>();

const STATUS_EVERY_MS = 10 * 60 * 1000;
let lastStatus = "";
let lastStatusAt = 0;

/** The summary line, when it changes (ignoring the minutes) or every 10 minutes. */
function logStatus(tasks: Task[]): void {
  const status = {
    running: [...startedAt.values()],
    waitingHuman: tasks.filter((task) => task.labels.includes(HUMAN_LABEL) && task.status !== DONE_STATUS).length,
    queued: tasks.filter((task) => isAgentTask(task) && task.status === READY_STATUS && !inFlight.has(task.id)).length,
  };
  const key = JSON.stringify({ ...status, running: status.running.map((r) => r.taskNumber) });
  if (key === lastStatus && Date.now() - lastStatusAt < STATUS_EVERY_MS) return;
  lastStatus = key;
  lastStatusAt = Date.now();
  console.log(formatLine(new Date(), null, "info", formatStatus(new Date(), status)));
}

/** Ends the current wait early (or the next one, if the loop is not waiting right now). */
function requestWake(): void {
  wakeRequested = true;
  wakeUp?.();
}

function onStopSignal(): void {
  if (!stopping) {
    stopping = true;
    stoppingSince = Date.now();
    const running = inFlight.size > 0 ? `espero a ${inFlight.size} task(s) en curso` : "no hay nada en curso";
    console.log("");
    log(null, "wait", `cerrando: no tomo tasks nuevas, ${running}. Otro Ctrl+C, pasado 1 s, corta ya.`);
    requestWake();
    return;
  }
  if (Date.now() - stoppingSince < REPEAT_SIGNAL_MS) return;
  console.log("");
  log(null, "fail", `corte inmediato: las tasks en curso quedan en ${IN_PROGRESS_STATUS}, la próxima corrida las recupera.`);
  killGroupsBeforeExit(childGroups);
  process.exit(130);
}

/** Waits `ms`, or less if a task finishes or a stop signal arrives. */
function sleep(ms: number): Promise<void> {
  if (wakeRequested) {
    wakeRequested = false;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      wakeUp = null;
      wakeRequested = false;
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakeUp = done;
  });
}

// ---------- poll ----------

/** How the terminal names what a PR in review is waiting for. */
const REVIEW_TEXT: Record<ReviewAction["kind"], string> = {
  wait: "esperando a Crysk",
  fix: "Crysk pidió cambios, va un agente",
  merge: "listo para mergear",
  escalate: "necesita un humano",
};

function describe(task: Task): string {
  const areas = task.labels.filter(isArea);
  const scope = areas.length > 0 ? areas.join(", ") : "sin área (todo el repo)";
  return `"${task.title}" [${task.priority}] (${scope})`;
}

interface OpenPr {
  url: string;
  number: number;
}

/** Settles one task in in-review. Returns its PR if an agent has to work on it. */
async function settleOpenPr(
  apiKey: string,
  repoRoot: string,
  task: Task,
  { dryRun, intervalSeconds }: Options,
): Promise<OpenPr | null> {
  let url = newestPrUrl(await fetchPrLinks(apiKey, task.id));
  if (!url) {
    // The agent may have opened the PR and died before reporting it: look it up by its branch.
    url = await findOpenPr(repoRoot, `agent/CW-${task.number}-${slugify(task.title)}`);
    if (url && !dryRun) {
      await linkPullRequest(apiKey, task, url, "Pull request");
      log(task, "info", `vinculé en Kaneo el PR de su rama, ${url}`);
    }
  }
  const pr = url ? prNumberFromUrl(url) : null;
  if (!url || pr === null) {
    logChanged(task, "info", `en ${IN_REVIEW_STATUS} sin PR: la salteo`);
    return null;
  }
  const state = await prState(repoRoot, pr);
  if (state === "MERGED") {
    if (dryRun) log(task, "info", `[dry-run] PR #${pr} ya mergeado, pasaría a ${DONE_STATUS}`);
    else {
      await closeDone(apiKey, repoRoot, task, pr, `El PR #${pr} se mergeó: la task pasa a ${DONE_STATUS}.`);
      await removeHumanLabel(apiKey, task);
    }
    return null;
  }
  // Without `agent-task` the PR belongs to a human: no merge and no agent.
  if (!isAgentTask(task)) return null;
  if (state !== "OPEN") {
    logChanged(task, "info", `el PR #${pr} está ${state}, lo dejo para un humano`);
    return null;
  }
  if ((await prMergeable(repoRoot, pr)) === "CONFLICTING") {
    logChanged(task, "wait", `PR #${pr}: conflictos con main`);
    return { url, number: pr };
  }
  const action = decideReview(await cryskStatus(repoRoot, pr, false), false);
  // Before a merge, mergePr says what happens: a second message would make both repeat on every poll.
  if (action.kind !== "merge" || dryRun) {
    logChanged(task, action.kind === "wait" ? "wait" : "info", `PR #${pr}: ${REVIEW_TEXT[action.kind]}`);
  }
  if (action.kind === "fix") return { url, number: pr };
  if (action.kind === "wait" || dryRun) return null;
  // A single run has no later poll to come back to a PR whose checks are still running.
  const waitForChecks = intervalSeconds === null;
  const result = await applyReviewAction(apiKey, repoRoot, task, pr, action, { canSendAgent: true, waitForChecks });
  return result === "needs-agent" ? { url, number: pr } : null;
}

/**
 * Step 1: settle the PRs of agent tasks in in-review. Merges and closes happen here; PRs whose
 * findings need the agent are returned so the selection can give them priority. Tasks handed to a
 * human are only closed once their PR is merged. A task that fails (e.g. GitHub does not answer) is
 * skipped until the next poll.
 */
async function settleOpenPrs(apiKey: string, repoRoot: string, tasks: Task[], options: Options): Promise<Map<string, OpenPr>> {
  const needsFix = new Map<string, OpenPr>();
  const runsDir = runsDirOf(repoRoot);
  const inReview = tasks.filter(
    (t) => t.status === IN_REVIEW_STATUS && (isAgentTask(t) || t.humanLabelId !== null) && !isHeld(runsDir, t),
  );
  for (const task of inReview) {
    try {
      const openPr = await settleOpenPr(apiKey, repoRoot, task, options);
      if (openPr) needsFix.set(task.id, openPr);
    } catch (error) {
      logError(task, "no pude revisar su PR", error);
    }
  }
  return needsFix;
}

/**
 * A failed run or a close that is not finished yet: until it is, no agent takes the task and its PR is
 * not merged.
 */
function isHeld(runsDir: string, task: Task): boolean {
  return hasPendingFailure(runsDir, task) || readPendingClose(runsDir, task) !== null;
}

/**
 * One poll: finish pending closes, recover cut runs, settle open PRs, then launch agents for the free
 * slots. Launched agents run in the background.
 */
async function poll(apiKey: string, options: Options): Promise<void> {
  const { dryRun, maxAgents, model } = options;
  const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  // Here and not only in the agent command, which is printed only when there is a task to take.
  if (dryRun) log(null, "info", `[dry-run] paquetes npx: ${CRYSK}, ${PLAYWRIGHT_MCP}`);
  const [fetched, blocks] = await Promise.all([fetchAllTasks(apiKey), fetchBlocks(apiKey)]);
  const closed = await completePendingCloses(apiKey, repoRoot, fetched, dryRun, inFlight);
  const known = closed ? await fetchAllTasks(apiKey) : fetched;
  const tasks = await recoverOrphans(apiKey, repoRoot, known, dryRun, inFlight);

  // Our own in-flight tasks are settled by their job (afterAgent), never here.
  const needsFix = await settleOpenPrs(apiKey, repoRoot, tasks.filter((task) => !inFlight.has(task.id)), options);
  // Merges and closes above may have changed statuses (and unblocked tasks), so read them again.
  const current = dryRun ? tasks : await fetchAllTasks(apiKey);
  const runsDir = runsDirOf(repoRoot);
  const held = new Set(current.filter((task) => isHeld(runsDir, task)).map((task) => task.id));
  const plan = decide(current, blocks, new Set(needsFix.keys()), new Set(inFlight.keys()), maxAgents, held);

  for (const { task, blockers } of plan.skipped) {
    logChanged(task, "info", `bloqueada por ${blockers.join(", ")}`);
  }
  if (plan.picks.length > 0 && Date.now() < pausedUntil) {
    logChanged(null, "wait", `pausado por el límite de uso de Claude hasta las ${hhmm(new Date(pausedUntil))}`);
    logStatus(current);
    return;
  }
  if (plan.picks.length === 0) {
    const reason =
      plan.occupied.length >= maxAgents
        ? `cupos llenos (${maxAgents}): ${plan.occupied.map((task) => `CW-${task.number}`).join(", ")}`
        : `nada para tomar (ninguna task en ${READY_STATUS} con ${AGENT_LABEL} está libre)`;
    logChanged(null, "info", reason);
    logStatus(current);
    return;
  }

  for (const { kind, task } of plan.picks) {
    if (stopping) return;
    const existingPr = kind === "review" ? (needsFix.get(task.id) ?? null) : null;
    const agentRun = planAgentRun(task, repoRoot, existingPr?.url ?? null, model);
    const what = kind === "review" ? `retomar el PR #${existingPr?.number}` : "implementar";
    if (dryRun) {
      log(task, "info", `[dry-run] lanzaría el agente para ${what}: ${describe(task)}`);
      console.log(`  rama: ${agentRun.branch}\n  worktree: ${agentRun.worktree}`);
      console.log(`  claude ${agentRun.args.filter((arg) => arg !== agentRun.prompt).map((arg) => JSON.stringify(arg)).join(" ")}`);
      console.log(`  --- prompt ---\n${agentRun.prompt}`);
      continue;
    }
    forgetMessage(task);
    log(task, "start", `${what}: ${describe(task)}`);
    const released = await removeHumanLabel(apiKey, task).catch((error: unknown) => {
      logError(task, `no pude sacarle ${HUMAN_LABEL}`, error);
      return task;
    });
    startedAt.set(task.id, { taskNumber: task.number, startedAt: new Date() });
    const job = runJob(apiKey, repoRoot, released, agentRun, existingPr).finally(() => {
      inFlight.delete(task.id);
      startedAt.delete(task.id);
      requestWake(); // a slot is free: look for the next task right away
    });
    inFlight.set(task.id, job);
  }
  if (!dryRun) logStatus(current);
}

/**
 * Runs one agent on one task, then settles its PR (merge, escalate or leave it for a retry). Never rejects.
 * The run file is removed only once the task is settled: if the dispatcher dies before that (waiting
 * for Crysk takes long) or settling fails, the next poll still knows the task is ours.
 */
async function runJob(apiKey: string, repoRoot: string, task: Task, agentRun: AgentRun, existingPr: OpenPr | null): Promise<void> {
  mkdirSync(worktreesDirOf(repoRoot), { recursive: true });
  let prUrl: string | null = existingPr?.url ?? null;
  let failure: string | null = null;
  const runsDir = runsDirOf(repoRoot);
  try {
    const result = await runAgent(agentRun, repoRoot, (pid) => registerRunningAgent(runsDir, task, agentRun, pid));
    writeAgentLog(runsDir, task, result);
    const denied = result.denials.length > 0 ? `, ${result.denials.length} permiso(s) denegado(s)` : "";
    log(
      task,
      result.isError ? "fail" : "info",
      `agente terminó${result.isError ? " con error" : ""} (${result.numTurns ?? "?"} turnos${denied}), log en runs/logs/CW-${task.number}.log`,
    );
    prUrl = result.prUrl ?? prUrl;
    if (result.usageLimit) {
      pausedUntil = Date.now() + USAGE_LIMIT_PAUSE_MS;
      try {
        const outcome = await requeueAfterUsageLimit(apiKey, repoRoot, task, agentRun.branch, prUrl, existingPr === null);
        if (outcome === "settled") rmSync(runFile(runsDir, task.number), { force: true });
      } catch (error) {
        logError(task, "no pude devolverla a la cola", error);
      }
      return;
    }
    if (result.isError) failure = "la ejecución del agente terminó con error";
  } catch (error) {
    failure = `el agente no terminó (${error instanceof Error ? error.message : String(error)})`;
    logError(task, failure);
  }
  // Written before anything else can fail: if the run's close is deferred or cut, a later poll must know it failed.
  if (failure) {
    try {
      recordRunFailure(runsDir, task.number, failure);
    } catch (error) {
      logError(task, "no pude guardar el fallo de la corrida", error);
      try {
        await handOverUnrecorded(apiKey, repoRoot, task, agentRun.branch, prUrl, existingPr === null, failure);
        rmSync(runFile(runsDir, task.number), { force: true });
      } catch (closeError) {
        logError(task, "error al cerrar", closeError);
      }
      return;
    }
  }
  try {
    const outcome = await afterAgent(apiKey, repoRoot, task, agentRun.branch, prUrl, existingPr === null, failure);
    if (outcome === "settled") rmSync(runFile(runsDir, task.number), { force: true });
  } catch (error) {
    logError(task, "error al cerrar", error);
  }
}

// ---------- main ----------

/** Reads one key from an env file without putting it in process.env, so no child process inherits it by accident. */
function readSecret(file: string, key: string): string {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    throw new Error(`Could not read ${file}`);
  }
  const value = parseEnv(content)[key];
  if (!value) throw new Error(`${key} is not set in ${file}`);
  return value;
}

interface Options {
  intervalSeconds: number | null;
  dryRun: boolean;
  maxAgents: number;
  /** Claude model alias or id for the agents (`claude --model`). */
  model: string;
}

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      interval: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "max-agents": { type: "string", default: "1" },
      model: { type: "string", default: "haiku" },
    },
  });
  const dryRun = values["dry-run"];
  const maxAgents = Number(values["max-agents"]);
  if (!Number.isInteger(maxAgents) || maxAgents < 1) throw new Error("--max-agents must be a positive integer");
  const model = values.model;
  if (values.interval === undefined) return { intervalSeconds: null, dryRun, maxAgents, model };
  const seconds = Number(values.interval);
  if (!Number.isInteger(seconds) || seconds < 10) {
    throw new Error("--interval must be an integer of at least 10 seconds");
  }
  return { intervalSeconds: seconds, dryRun, maxAgents, model };
}

async function main(): Promise<void> {
  const options = parseOptions();
  const { intervalSeconds, maxAgents, model } = options;
  const apiKey = readSecret(ENV_FILE, "KANEO_API_KEY");
  setChildEnv(factoryEnv(process.env, readSecret(GITHUB_ENV_FILE, "GH_TOKEN")));
  process.on("SIGINT", onStopSignal);
  process.on("SIGTERM", onStopSignal);

  if (intervalSeconds === null) {
    // One-shot: fill the slots once and wait for those agents to finish.
    await poll(apiKey, options);
    await Promise.all(inFlight.values());
    return;
  }

  console.log(
    `Polling cada ${intervalSeconds}s, hasta ${maxAgents} agente(s) a la vez con ${model} ` +
      "(Ctrl+C: termina lo que está en curso y cierra; otra vez, pasado 1 s: corta ya)",
  );
  while (!stopping) {
    try {
      await poll(apiKey, options);
    } catch (error) {
      // In loop mode a failed poll (e.g. Kaneo restarting) should not kill the process.
      logError(null, "error en el poll", error);
    }
    // Woken early when an agent's job ends (a slot is free) or on Ctrl+C. A failed run removes
    // agent-task (or escalates), so freeing a slot cannot loop on the same task.
    if (!stopping) await sleep(intervalSeconds * 1000);
  }
  await Promise.all(inFlight.values());
  log(null, "info", "dispatcher cerrado.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
