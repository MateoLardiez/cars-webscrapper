/**
 * Dispatcher of the software factory.
 *
 * Each run (once, or every --interval seconds):
 * 0. Agent tasks left in `in-progress` by a run that was cut (suspend, power loss, second Ctrl+C):
 *    if the agent recorded in runs/ is gone, back to `in-review` (it has a PR) or `to-do`.
 * 1. Pull requests of agent tasks in `in-review` (with `agent-task`):
 *    - merged by hand: the task moves to `done`;
 *    - Crysk loop closed with no blocking finding: squash-merge, task to `done`;
 *    - findings to fix: the agent runs its review loop on it (step 2).
 * 2. One agent at a time (`claude -p`, prompt in agent-prompt.md). Open PRs with findings come
 *    first; otherwise the next `to-do` task with `agent-task` not blocked by an unfinished task.
 *    The agent implements the task, opens the PR and answers Crysk's review until it closes.
 * 3. After the agent, deterministic code decides: merge, or escalate to a human (Kaneo comment,
 *    desktop notification and a GitHub mention) when blocking findings remain.
 *
 * Usage:
 *   npx tsx tools/factory/dispatcher.ts                 # run once and exit
 *   npx tsx tools/factory/dispatcher.ts --interval 90   # run every 90 seconds
 *   npx tsx tools/factory/dispatcher.ts --dry-run       # print only, change nothing
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { factoryEnv } from "./lib/factoryEnv.ts";
import { isArea, needsHumanMerge, profileFor } from "./lib/profiles.ts";
import { formatLine, formatStatus, hhmm, type Mark } from "./lib/log.ts";
import { isUsageLimit } from "./lib/usageLimit.ts";
import { isAgentRunning, readRun, runFile } from "./lib/runs.ts";
import {
  decideReview,
  newestPrUrl,
  parseCryskStatus,
  prNumberFromUrl,
  runPrUrl,
  type PrSummary,
  type ReviewAction,
} from "./lib/review.ts";
import {
  AGENT_LABEL,
  DONE_STATUS,
  HUMAN_LABEL,
  IN_PROGRESS_STATUS,
  IN_REVIEW_STATUS,
  PRIORITY_ORDER,
  READY_STATUS,
  decide,
  isAgentTask,
  type Block,
  type Priority,
  type Task,
} from "./lib/select.ts";
// Shared with the factory UI, which reads these files (tools/factory/ui).
import type { RunningAgent } from "./ui/src/lib/runningAgent.ts";

const KANEO_URL = process.env.KANEO_URL ?? "http://localhost:5173";
const PROJECT_ID = process.env.KANEO_PROJECT_ID ?? "zqkq7jtldcvxardzfsdyka33";
const ENV_FILE = join(homedir(), ".config", "factory", "kaneo.env");
const GITHUB_ENV_FILE = join(homedir(), ".config", "factory", "github.env");

/** Set once in main(): the environment of every child process, reaching GitHub only through the repo-scoped token (lib/factoryEnv.ts). */
let childEnv: NodeJS.ProcessEnv = {};

// The agent may wait for Crysk reviews (up to 75 min each) inside its loop.
const AGENT_TIMEOUT_MS = 180 * 60 * 1000;

/** After Claude's usage limit, no agent is launched for this long (then one try shows if it reset). */
const USAGE_LIMIT_PAUSE_MS = 15 * 60 * 1000;

/**
 * The agent's own Playwright server. `--isolated` gives each instance a temporary browser profile,
 * so agents running in parallel do not fight over the shared one of the user's `playwright` server.
 */
const BROWSER_MCP_CONFIG = JSON.stringify({
  mcpServers: { browser: { command: "npx", args: ["-y", "@playwright/mcp@latest", "--isolated"] } },
});

// Prefix-based deny rules are a seatbelt, not a guarantee: the real protection for main
// is GitHub branch protection (step 7). Merging is the dispatcher's job, never the agent's.
const DISALLOWED_TOOLS = [
  "Bash(git push --force *)",
  "Bash(git push -f *)",
  "Bash(git push origin main *)",
  "Bash(git reset --hard *)",
  "Bash(gh pr merge *)",
  // Env files hold secrets (e.g. apps/backend/.env); the agent never needs them.
  "Read(**/.env)",
  "Read(**/.env.*)",
  "Bash(gh pr comment * /crysk override*)",
  "mcp__playwright", // the user's shared-profile server: agents use mcp__browser instead
  "mcp__kaneo__delete_task",
  "mcp__kaneo__delete_label",
  "mcp__kaneo__delete_task_comment",
  "mcp__kaneo__delete_task_relation",
  "mcp__kaneo__move_task",
  "mcp__kaneo__create_project",
  "mcp__kaneo__update_project",
];

interface TasksPage {
  tasks: Task[];
  totalPages: number;
  relatedTotalPages: number;
}

// ---------- response parsing (the API returns unknown JSON, so we narrow it by hand) ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITY_ORDER as readonly string[]).includes(value);
}

function parseTask(raw: unknown): Task {
  if (
    !isRecord(raw) ||
    typeof raw.id !== "string" ||
    typeof raw.number !== "number" ||
    typeof raw.title !== "string" ||
    typeof raw.status !== "string" ||
    !Array.isArray(raw.labels)
  ) {
    throw new Error(`Unexpected task shape: ${JSON.stringify(raw).slice(0, 200)}`);
  }
  const parsedLabels = raw.labels.flatMap((label: unknown) =>
    isRecord(label) && typeof label.name === "string" && typeof label.id === "string"
      ? [{ id: label.id, name: label.name }]
      : [],
  );
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    status: raw.status,
    priority: isPriority(raw.priority) ? raw.priority : "no-priority",
    labels: parsedLabels.map((label) => label.name),
    agentLabelId: parsedLabels.find((label) => label.name === AGENT_LABEL)?.id ?? null,
    humanLabelId: parsedLabels.find((label) => label.name === HUMAN_LABEL)?.id ?? null,
  };
}

function parseTasksPage(body: unknown): TasksPage {
  if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.columns)) {
    throw new Error("Unexpected response: missing data.columns");
  }
  const tasks: Task[] = [];
  for (const column of body.data.columns) {
    if (!isRecord(column) || !Array.isArray(column.tasks)) {
      throw new Error("Unexpected response: column without tasks");
    }
    tasks.push(...column.tasks.map(parseTask));
  }
  const pagination = isRecord(body.pagination) ? body.pagination : {};
  return {
    tasks,
    totalPages: typeof pagination.totalPages === "number" ? pagination.totalPages : 1,
    relatedTotalPages:
      typeof pagination.relatedTotalPages === "number" ? pagination.relatedTotalPages : 1,
  };
}

/** Keeps only `blocks` relations. Kaneo stores them as "source blocks target". */
function parseBlocks(body: unknown): Block[] {
  if (!Array.isArray(body)) throw new Error("Unexpected response: relations is not an array");
  return body.flatMap((raw: unknown) => {
    if (
      !isRecord(raw) ||
      typeof raw.sourceTaskId !== "string" ||
      typeof raw.targetTaskId !== "string" ||
      typeof raw.relationType !== "string"
    ) {
      throw new Error(`Unexpected relation shape: ${JSON.stringify(raw).slice(0, 200)}`);
    }
    return raw.relationType === "blocks"
      ? [{ blockerId: raw.sourceTaskId, blockedId: raw.targetTaskId }]
      : [];
  });
}

// ---------- Kaneo API ----------

async function getJson(apiKey: string, path: string): Promise<unknown> {
  const url = `${KANEO_URL}/api${path}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!response.ok) {
    throw new Error(`GET ${url} failed: HTTP ${response.status}`);
  }
  return response.json();
}

async function send(
  apiKey: string,
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body?: Record<string, string>,
): Promise<void> {
  const url = `${KANEO_URL}/api${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    throw new Error(`${method} ${url} failed: HTTP ${response.status} ${await response.text()}`);
  }
}

async function fetchTaskStatus(apiKey: string, taskId: string): Promise<string> {
  const body = await getJson(apiKey, `/task/${taskId}`);
  if (!isRecord(body) || typeof body.status !== "string") {
    throw new Error(`Unexpected response for task ${taskId}: missing status`);
  }
  return body.status;
}

/** The task's pull requests, from the links the dispatcher stores in Kaneo. */
async function fetchPrLinks(apiKey: string, taskId: string): Promise<string[]> {
  const body = await getJson(apiKey, `/external-link/task/${taskId}`);
  if (!Array.isArray(body)) return [];
  return body.flatMap((raw: unknown) =>
    isRecord(raw) && raw.resourceType === "pull_request" && typeof raw.url === "string" ? [raw.url] : [],
  );
}

async function fetchBlocks(apiKey: string): Promise<Block[]> {
  return parseBlocks(await getJson(apiKey, `/task-relation/project/${PROJECT_ID}`));
}

async function fetchTasksPage(apiKey: string, page: number, relatedPage: number): Promise<TasksPage> {
  return parseTasksPage(
    await getJson(apiKey, `/task/tasks/${PROJECT_ID}?limit=100&page=${page}&relatedPage=${relatedPage}`),
  );
}

/** Joins two copies of a task that come from different related pages, each with some of its labels. */
function mergeLabels(task: Task, other: Task): Task {
  return {
    ...task,
    labels: [...task.labels, ...other.labels],
    agentLabelId: task.agentLabelId ?? other.agentLabelId,
    humanLabelId: task.humanLabelId ?? other.humanLabelId,
  };
}

/** One page of tasks with all their labels: Kaneo splits them over related pages that repeat the tasks. */
async function fetchTasksWithAllLabels(apiKey: string, page: number): Promise<TasksPage> {
  const first = await fetchTasksPage(apiKey, page, 1);
  const byId = new Map(first.tasks.map((task) => [task.id, task]));
  for (let relatedPage = 2; relatedPage <= first.relatedTotalPages; relatedPage++) {
    for (const task of (await fetchTasksPage(apiKey, page, relatedPage)).tasks) {
      const known = byId.get(task.id);
      byId.set(task.id, known ? mergeLabels(known, task) : task);
    }
  }
  return { ...first, tasks: [...byId.values()] };
}

async function fetchAllTasks(apiKey: string): Promise<Task[]> {
  const first = await fetchTasksWithAllLabels(apiKey, 1);
  const tasks = [...first.tasks];
  for (let page = 2; page <= first.totalPages; page++) {
    tasks.push(...(await fetchTasksWithAllLabels(apiKey, page)).tasks);
  }
  return tasks;
}

async function comment(apiKey: string, task: Task, content: string): Promise<void> {
  await send(apiKey, "POST", `/comment/${task.id}`, { content });
}

async function setStatus(apiKey: string, task: Task, status: string): Promise<void> {
  await send(apiKey, "PUT", `/task/status/${task.id}`, { status });
}

async function removeAgentLabel(apiKey: string, task: Task): Promise<void> {
  if (task.agentLabelId) await send(apiKey, "DELETE", `/label/${task.agentLabelId}/task`);
}

let workspaceId: string | null = null;

async function fetchWorkspaceId(apiKey: string): Promise<string> {
  if (workspaceId) return workspaceId;
  const body = await getJson(apiKey, `/project/${PROJECT_ID}`);
  if (!isRecord(body) || typeof body.workspaceId !== "string") {
    throw new Error(`Unexpected response for project ${PROJECT_ID}: missing workspaceId`);
  }
  workspaceId = body.workspaceId;
  return workspaceId;
}

/** Marks the task as waiting for a human. Kaneo keeps one copy of each label per task, so this creates it. */
async function addHumanLabel(apiKey: string, task: Task): Promise<void> {
  if (task.humanLabelId) return;
  await send(apiKey, "POST", "/label", {
    name: HUMAN_LABEL,
    color: "#dc2626",
    workspaceId: await fetchWorkspaceId(apiKey),
    taskId: task.id,
  });
}

/** An agent takes the task again: it no longer waits for a human. */
async function removeHumanLabel(apiKey: string, task: Task): Promise<void> {
  if (task.humanLabelId) await send(apiKey, "DELETE", `/label/${task.humanLabelId}/task`);
}

// ---------- graceful shutdown ----------

/**
 * Children run in their own process group (`detached`), so a Ctrl+C in the terminal reaches only the
 * dispatcher, which decides: the first one stops taking tasks and lets running work finish, the
 * second one kills every child group and exits.
 */
const childGroups = new Set<number>();
let stopping = false;
let wakeUp: (() => void) | null = null;
let wakeRequested = false;

/** No agent is launched before this time (Claude's usage limit was hit). */
let pausedUntil = 0;

/** Tasks this dispatcher is working on (agent running or waiting for Crysk), by task id. */
const inFlight = new Map<string, Promise<void>>();
/** When each in-flight task started, for the status line. */
const startedAt = new Map<string, { taskNumber: number; startedAt: Date }>();

// ---------- terminal output (format in lib/log.ts) ----------

function log(task: Task | null, mark: Mark, message: string): void {
  console.log(formatLine(new Date(), task?.number ?? null, mark, message));
}

function logError(task: Task | null, message: string, error?: unknown): void {
  const detail = error === undefined ? "" : `: ${error instanceof Error ? error.message : String(error)}`;
  console.error(formatLine(new Date(), task?.number ?? null, "fail", `${message}${detail}`));
}

/** Last message printed per task (or "" for the dispatcher), so a state repeated every poll prints once. */
const lastMessage = new Map<string, string>();

function logChanged(task: Task | null, mark: Mark, message: string): void {
  const key = task?.id ?? "";
  if (lastMessage.get(key) === message) return;
  lastMessage.set(key, message);
  log(task, mark, message);
}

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

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM"); // negative pid: the whole group (claude and its MCP servers, shells, ...)
  } catch {
    // already gone
  }
}

function onStopSignal(): void {
  if (!stopping) {
    stopping = true;
    const running = inFlight.size > 0 ? `espero a ${inFlight.size} task(s) en curso` : "no hay nada en curso";
    console.log("");
    log(null, "wait", `cerrando: no tomo tasks nuevas, ${running}. Ctrl+C otra vez corta ya.`);
    requestWake();
    return;
  }
  console.log("");
  log(null, "fail", `corte inmediato: las tasks en curso quedan en ${IN_PROGRESS_STATUS}, la próxima corrida las recupera.`);
  for (const pid of childGroups) killGroup(pid);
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

// ---------- shell helpers (git, gh, crysk) ----------

/** Runs a command and resolves with stdout even when it exits non-zero (some CLIs report through exit codes). */
function run(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const pid = child.pid;
    if (pid !== undefined) childGroups.add(pid);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject); // the command could not start at all
    child.on("close", (code) => {
      if (pid !== undefined) childGroups.delete(pid);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** MERGEABLE, CONFLICTING or UNKNOWN. GitHub computes it lazily after a push, so UNKNOWN is retried a few times. */
async function prMergeable(repoRoot: string, pr: number): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const result = await run("gh", ["pr", "view", String(pr), "--json", "mergeable", "--jq", ".mergeable"], repoRoot);
    const value = result.stdout.trim();
    if (value !== "UNKNOWN" || attempt >= 4) return value || "UNKNOWN";
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

async function prState(repoRoot: string, pr: number): Promise<string> {
  const result = await run("gh", ["pr", "view", String(pr), "--json", "state", "--jq", ".state"], repoRoot);
  if (result.code !== 0) throw new Error(`gh pr view ${pr} failed: ${result.stderr.trim()}`);
  return result.stdout.trim(); // OPEN, MERGED or CLOSED
}

/** `crysk status --json` for a PR. With `wait`, blocks until the running review ends (Crysk caps it at 90 min). */
async function cryskStatus(repoRoot: string, pr: number, wait: boolean) {
  const args = ["-y", "crysk", "status", "--pr", String(pr), "--json", ...(wait ? ["--wait"] : [])];
  const result = await run("npx", args, repoRoot);
  try {
    return parseCryskStatus(JSON.parse(result.stdout));
  } catch {
    throw new Error(`crysk status --pr ${pr} gave no usable JSON (exit ${result.code}): ${result.stderr.trim().slice(-300)}`);
  }
}

// ---------- agent launch ----------

/** "Agregar adaptador para CarOne (carone.com.ar)" -> "agregar-adaptador-para-carone-carone-com-ar" (max 40 chars). */
function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
}

interface AgentRun {
  branch: string;
  worktree: string;
  prompt: string;
  args: string[];
}

function worktreesDirOf(repoRoot: string): string {
  return join(repoRoot, "..", `${basename(repoRoot)}-worktrees`);
}

function worktreeOf(repoRoot: string, task: Task): string {
  return join(worktreesDirOf(repoRoot), `CW-${task.number}`);
}

function planAgentRun(task: Task, repoRoot: string, prUrl: string | null, model: string): AgentRun {
  const branch = `agent/CW-${task.number}-${slugify(task.title)}`;
  const worktree = worktreeOf(repoRoot, task);
  const profile = profileFor(task.labels);

  const values: Record<string, string> = {
    TASK_NUMBER: String(task.number),
    TASK_ID: task.id,
    TASK_TITLE: task.title,
    BRANCH: branch,
    WORKTREE: worktree,
    REPO: repoRoot,
    SCOPE: profile.scope,
    // Per-task ports, so agents running in parallel can each start the app.
    BACKEND_PORT: String(4000 + task.number),
    FRONTEND_PORT: String(6000 + task.number),
    PR: prUrl ?? "ninguno",
  };
  const template = readFileSync(join(repoRoot, "tools", "factory", "agent-prompt.md"), "utf8");
  const prompt = template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`Unknown placeholder ${match} in agent-prompt.md`);
    return value;
  });

  const args = [
    "-p",
    prompt,
    "--output-format",
    "json",
    "--model",
    model, // explicit, so the agent does not inherit the model of the user's own settings
    "--permission-mode",
    "dontAsk",
    "--add-dir",
    worktreesDirOf(repoRoot),
    "--mcp-config",
    BROWSER_MCP_CONFIG,
    // The area's agent (.claude/agents/factory-<area>.md) adds its instructions to Claude Code's own.
    ...(profile.agent ? ["--agent", profile.agent] : []),
    "--allowedTools",
    ...profile.allowedTools,
    "--disallowedTools",
    ...DISALLOWED_TOOLS,
  ];
  return { branch, worktree, prompt, args };
}

interface AgentResult {
  isError: boolean;
  /** The run was cut by Claude's usage limit, not by the agent. */
  usageLimit: boolean;
  /** Tool calls the permission rules denied, e.g. `Bash: npm ci | tail -3`. */
  denials: string[];
  /** The agent's whole final answer. */
  text: string;
  numTurns: number | null;
  prUrl: string | null;
}

function parseDenials(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((denial: unknown) => {
    if (!isRecord(denial) || typeof denial.tool_name !== "string") return [];
    const input = isRecord(denial.tool_input) ? denial.tool_input : {};
    const detail = typeof input.command === "string" ? input.command : JSON.stringify(input);
    return [`${denial.tool_name}: ${detail.slice(0, 300)}`];
  });
}

/** Reads `claude -p --output-format json` output. The prompt asks the agent to end with "PR_URL: <url|none>". */
function parseAgentOutput(stdout: string): AgentResult {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return { isError: true, usageLimit: isUsageLimit(true, stdout), denials: [], text: stdout, numTurns: null, prUrl: null };
  }
  if (!isRecord(body)) return { isError: true, usageLimit: false, denials: [], text: stdout, numTurns: null, prUrl: null };
  const result = typeof body.result === "string" ? body.result : "";
  const prMatch = /^PR_URL:\s*(\S+)\s*$/m.exec(result);
  const prUrl = prMatch?.[1] && prMatch[1] !== "none" ? prMatch[1] : null;
  const isError = body.is_error === true;
  return {
    isError,
    usageLimit: isUsageLimit(isError, result),
    denials: parseDenials(body.permission_denials),
    text: result,
    numTurns: typeof body.num_turns === "number" ? body.num_turns : null,
    prUrl,
  };
}

function runAgent(agentRun: AgentRun, repoRoot: string, onStart: (pid: number) => void): Promise<AgentResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", agentRun.args, {
      cwd: repoRoot, // the Kaneo MCP server is configured with local scope for this folder
      env: childEnv,
      detached: true, // own process group: see onStopSignal
      stdio: ["ignore", "pipe", "inherit"],
    });
    const pid = child.pid;
    if (pid !== undefined) {
      childGroups.add(pid);
      onStart(pid);
    }
    // Our own timeout kills the whole group; spawn's `timeout` would leave claude's children behind.
    const timer = setTimeout(() => {
      if (pid !== undefined) killGroup(pid);
    }, AGENT_TIMEOUT_MS);
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (pid !== undefined) childGroups.delete(pid);
      if (signal) {
        reject(new Error(`claude was killed by ${signal} (timeout is ${AGENT_TIMEOUT_MS / 60000} min)`));
        return;
      }
      const result = parseAgentOutput(stdout);
      resolve(code === 0 ? result : { ...result, isError: true, usageLimit: isUsageLimit(true, result.text) });
    });
  });
}

// ---------- running-agents registry (read by the factory UI) ----------

function runsDirOf(repoRoot: string): string {
  return join(repoRoot, "tools", "factory", "runs");
}

/**
 * One file per running agent, removed once its task is settled. If the dispatcher is killed the file
 * stays behind, so readers must check that `pid` is still alive. That leftover is also how the next
 * run knows the factory left the task in in-progress (recoverOrphans).
 */
function registerRunningAgent(runsDir: string, task: Task, agentRun: AgentRun, pid: number): void {
  const agent: RunningAgent = {
    taskNumber: task.number,
    taskId: task.id,
    taskTitle: task.title,
    branch: agentRun.branch,
    worktree: agentRun.worktree,
    pid,
    startedAt: new Date().toISOString(),
  };
  mkdirSync(runsDir, { recursive: true });
  writeFileSync(runFile(runsDir, task.number), JSON.stringify(agent, null, 2));
}

// ---------- outcomes: merge, close, escalate ----------

async function removeWorktree(repoRoot: string, task: Task): Promise<void> {
  const worktree = worktreeOf(repoRoot, task);
  if (!existsSync(worktree)) return;
  const result = await run("git", ["worktree", "remove", "--force", worktree], repoRoot);
  if (result.code !== 0) logError(task, `no se pudo borrar el worktree ${worktree}: ${result.stderr.trim()}`);
}

/** The PR was merged (by us or by hand): the task is done and its worktree goes away. */
async function closeDone(apiKey: string, repoRoot: string, task: Task, pr: number, how: string): Promise<void> {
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

async function applyReviewAction(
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
async function afterAgent(
  apiKey: string,
  repoRoot: string,
  task: Task,
  prUrl: string | null,
  isNewPr: boolean,
  failure: string | null,
): Promise<void> {
  const pr = prUrl ? prNumberFromUrl(prUrl) : null;
  if (prUrl && isNewPr) {
    await send(apiKey, "POST", `/external-link/task/${task.id}`, {
      url: prUrl,
      title: `Pull request ${pr ?? ""}`.trim(),
      resourceType: "pull_request",
    });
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

/** The open PR of a branch, if any: an agent cut short may have opened it without reporting it. */
async function findOpenPr(repoRoot: string, branch: string): Promise<string | null> {
  const result = await run("gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"], repoRoot);
  const url = result.stdout.trim();
  return result.code === 0 && url !== "" ? url : null;
}

/**
 * Claude's usage limit cut the run: not a reason to call a human. The task keeps `agent-task` and goes
 * back to the queue, in-review if its branch has a PR (the next poll settles it) or to-do if not
 * (the next agent reuses the worktree and what the previous one left there).
 */
async function requeueAfterUsageLimit(apiKey: string, repoRoot: string, task: Task, branch: string, knownPrUrl: string | null, isNewPr: boolean): Promise<void> {
  const prUrl = knownPrUrl ?? (await findOpenPr(repoRoot, branch));
  const pr = prUrl ? prNumberFromUrl(prUrl) : null;
  if (prUrl && isNewPr) {
    await send(apiKey, "POST", `/external-link/task/${task.id}`, {
      url: prUrl,
      title: `Pull request ${pr ?? ""}`.trim(),
      resourceType: "pull_request",
    });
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

// ---------- recovery of tasks left in-progress ----------

function parsePrSummary(raw: unknown): PrSummary[] {
  if (!isRecord(raw) || typeof raw.url !== "string" || typeof raw.state !== "string") return [];
  return [{ url: raw.url, state: raw.state, closedAt: typeof raw.closedAt === "string" ? raw.closedAt : null }];
}

/** Runs a `gh ... --json` command. Throws if GitHub does not answer: "there is no PR" must be certain. */
async function ghJson(repoRoot: string, args: string[]): Promise<unknown> {
  const result = await run("gh", args, repoRoot);
  if (result.code !== 0) throw new Error(`gh ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return JSON.parse(result.stdout);
}

/** Every PR the cut run may be about: its branch's, and the linked one (the title may have changed). */
async function fetchRunPrs(repoRoot: string, branch: string, linkedUrl: string | null): Promise<PrSummary[]> {
  const fields = ["--json", "url,state,closedAt"];
  const ofBranch = await ghJson(repoRoot, ["pr", "list", "--head", branch, "--state", "all", ...fields]);
  const linked = linkedUrl ? await ghJson(repoRoot, ["pr", "view", linkedUrl, ...fields]) : null;
  return [...(Array.isArray(ofBranch) ? ofBranch : []), linked].flatMap(parsePrSummary);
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
  const status = url ? IN_REVIEW_STATUS : READY_STATUS;
  if (dryRun) {
    log(task, "info", `[dry-run] su agente se cortó, pasaría a ${status}`);
    return { ...task, status };
  }
  if (url && !links.includes(url)) {
    await send(apiKey, "POST", `/external-link/task/${task.id}`, { url, title: "Pull request", resourceType: "pull_request" });
  }
  await setStatus(apiKey, task, status);
  await comment(apiKey, task, `La corrida del agente se cortó sin cerrar la task: el dispatcher la pasó a ${status}.`);
  rmSync(runFile(runsDir, task.number), { force: true });
  log(task, "wait", `su agente se cortó: pasa a ${status}`);
  return { ...task, status };
}

/** Step 0. A task that cannot be recovered now stays as it is and is tried again on the next poll. */
async function recoverOrphans(apiKey: string, repoRoot: string, tasks: Task[], dryRun: boolean): Promise<Task[]> {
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

/** How the terminal names what a PR in review is waiting for. */
const REVIEW_TEXT: Record<ReviewAction["kind"], string> = {
  wait: "esperando a Crysk",
  fix: "Crysk pidió cambios, va un agente",
  merge: "listo para mergear",
  escalate: "necesita un humano",
};

/** The agent's full output, appended per task: the terminal only says where it is. */
function writeAgentLog(runsDir: string, task: Task, result: AgentResult): void {
  const dir = join(runsDir, "logs");
  mkdirSync(dir, { recursive: true });
  const denials = result.denials.length > 0 ? `\nPermisos denegados:\n${result.denials.map((d) => `- ${d}`).join("\n")}\n` : "";
  appendFileSync(
    join(dir, `CW-${task.number}.log`),
    `\n===== ${new Date().toISOString()} error=${result.isError} turnos=${result.numTurns ?? "?"} PR=${result.prUrl ?? "ninguno"}\n` +
      `${result.text}\n${denials}`,
  );
}

function describe(task: Task): string {
  const areas = task.labels.filter(isArea);
  const scope = areas.length > 0 ? areas.join(", ") : "sin área (todo el repo)";
  return `"${task.title}" [${task.priority}] (${scope})`;
}

// ---------- main ----------

interface OpenPr {
  url: string;
  number: number;
}

/**
 * Step 1: settle the PRs of agent tasks in in-review. Merges and closes happen here; PRs whose
 * findings need the agent are returned so the selection can give them priority.
 */
async function settleOpenPrs(apiKey: string, repoRoot: string, tasks: Task[], dryRun: boolean): Promise<Map<string, OpenPr>> {
  const needsFix = new Map<string, OpenPr>();
  for (const task of tasks.filter((t) => isAgentTask(t) && t.status === IN_REVIEW_STATUS)) {
    let url = newestPrUrl(await fetchPrLinks(apiKey, task.id));
    if (!url) {
      // The agent may have opened the PR and died before reporting it: look it up by its branch.
      url = await findOpenPr(repoRoot, `agent/CW-${task.number}-${slugify(task.title)}`);
      if (url && !dryRun) {
        await send(apiKey, "POST", `/external-link/task/${task.id}`, { url, title: "Pull request", resourceType: "pull_request" });
        log(task, "info", `vinculé en Kaneo el PR de su rama, ${url}`);
      }
    }
    const pr = url ? prNumberFromUrl(url) : null;
    if (!url || pr === null) {
      logChanged(task, "info", `en ${IN_REVIEW_STATUS} sin PR: la salteo`);
      continue;
    }
    const state = await prState(repoRoot, pr);
    if (state === "MERGED") {
      if (dryRun) log(task, "info", `[dry-run] PR #${pr} ya mergeado, pasaría a ${DONE_STATUS}`);
      else await closeDone(apiKey, repoRoot, task, pr, `El PR #${pr} se mergeó: la task pasa a ${DONE_STATUS}.`);
      continue;
    }
    if (state !== "OPEN") {
      logChanged(task, "info", `el PR #${pr} está ${state}, lo dejo para un humano`);
      continue;
    }
    if ((await prMergeable(repoRoot, pr)) === "CONFLICTING") {
      logChanged(task, "wait", `PR #${pr}: conflictos con main`);
      needsFix.set(task.id, { url, number: pr });
      continue;
    }
    const action = decideReview(await cryskStatus(repoRoot, pr, false), false);
    logChanged(task, action.kind === "wait" ? "wait" : "info", `PR #${pr}: ${REVIEW_TEXT[action.kind]}`);
    if (action.kind === "fix") needsFix.set(task.id, { url, number: pr });
    else if (action.kind !== "wait" && !dryRun) await applyReviewAction(apiKey, repoRoot, task, pr, action, false);
  }
  return needsFix;
}

/** One poll: recover cut runs, settle open PRs, then launch agents for the free slots. Launched agents run in the background. */
async function poll(apiKey: string, options: Options): Promise<void> {
  const { dryRun, maxAgents, model } = options;
  const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const [fetched, blocks] = await Promise.all([fetchAllTasks(apiKey), fetchBlocks(apiKey)]);
  const tasks = await recoverOrphans(apiKey, repoRoot, fetched, dryRun);

  // Our own in-flight tasks are settled by their job (afterAgent), never here.
  const needsFix = await settleOpenPrs(apiKey, repoRoot, tasks.filter((task) => !inFlight.has(task.id)), dryRun);
  // Merges and closes above may have changed statuses (and unblocked tasks), so read them again.
  const current = dryRun ? tasks : await fetchAllTasks(apiKey);
  const plan = decide(current, blocks, new Set(needsFix.keys()), new Set(inFlight.keys()), maxAgents);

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
    lastMessage.delete(task.id);
    log(task, "start", `${what}: ${describe(task)}`);
    await removeHumanLabel(apiKey, task).catch((error: unknown) => logError(task, `no pude sacarle ${HUMAN_LABEL}`, error));
    startedAt.set(task.id, { taskNumber: task.number, startedAt: new Date() });
    const job = runJob(apiKey, repoRoot, task, agentRun, existingPr).finally(() => {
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
        await requeueAfterUsageLimit(apiKey, repoRoot, task, agentRun.branch, prUrl, existingPr === null);
        rmSync(runFile(runsDir, task.number), { force: true });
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
  try {
    await afterAgent(apiKey, repoRoot, task, prUrl, existingPr === null, failure);
    rmSync(runFile(runsDir, task.number), { force: true });
  } catch (error) {
    logError(task, "error al cerrar", error);
  }
}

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
  childEnv = factoryEnv(process.env, readSecret(GITHUB_ENV_FILE, "GH_TOKEN"));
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
      "(Ctrl+C: termina lo que está en curso y cierra; dos veces: corta ya)",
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
