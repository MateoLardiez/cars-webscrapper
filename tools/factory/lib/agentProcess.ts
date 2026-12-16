/** Launching and tracking the agent (`claude -p`): its prompt, worktree, output, run file and log. */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isRecord } from "./json.ts";
import { logError } from "./output.ts";
import { profileFor } from "./profiles.ts";
import { runFile } from "./runs.ts";
import type { Task } from "./select.ts";
import { childGroups, getChildEnv, killGroup, run } from "./shell.ts";
import { isUsageLimit } from "./usageLimit.ts";
import { CRYSK, PLAYWRIGHT_MCP } from "./versions.ts";
// Shared with the factory UI, which reads these files (tools/factory/ui).
import type { RunningAgent } from "../ui/src/lib/runningAgent.ts";

// The agent may wait for Crysk reviews (up to 75 min each) inside its loop.
const AGENT_TIMEOUT_MS = 180 * 60 * 1000;

/**
 * The agent's own Playwright server. `--isolated` gives each instance a temporary browser profile,
 * so agents running in parallel do not fight over the shared one of the user's `playwright` server.
 */
const BROWSER_MCP_CONFIG = JSON.stringify({
  mcpServers: { browser: { command: "npx", args: ["-y", PLAYWRIGHT_MCP, "--isolated"] } },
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

/** "Agregar adaptador para CarOne (carone.com.ar)" -> "agregar-adaptador-para-carone-carone-com-ar" (max 40 chars). */
export function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
}

export interface AgentRun {
  branch: string;
  worktree: string;
  prompt: string;
  args: string[];
}

export function worktreesDirOf(repoRoot: string): string {
  return join(repoRoot, "..", `${basename(repoRoot)}-worktrees`);
}

function worktreeOf(repoRoot: string, task: Task): string {
  return join(worktreesDirOf(repoRoot), `CW-${task.number}`);
}

export function planAgentRun(task: Task, repoRoot: string, prUrl: string | null, model: string): AgentRun {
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
    CRYSK,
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

export interface AgentResult {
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

export function runAgent(agentRun: AgentRun, repoRoot: string, onStart: (pid: number) => void): Promise<AgentResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", agentRun.args, {
      cwd: repoRoot, // the Kaneo MCP server is configured with local scope for this folder
      env: getChildEnv(),
      detached: true, // own process group: see childGroups in lib/shell.ts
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

export function runsDirOf(repoRoot: string): string {
  return join(repoRoot, "tools", "factory", "runs");
}

/**
 * One file per running agent, removed once its task is settled. If the dispatcher is killed the file
 * stays behind, so readers must check that `pid` is still alive. That leftover is also how the next
 * run knows the factory left the task in in-progress (recoverOrphans).
 */
export function registerRunningAgent(runsDir: string, task: Task, agentRun: AgentRun, pid: number): void {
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

/** The agent's full output, appended per task: the terminal only says where it is. */
export function writeAgentLog(runsDir: string, task: Task, result: AgentResult): void {
  const dir = join(runsDir, "logs");
  mkdirSync(dir, { recursive: true });
  const denials = result.denials.length > 0 ? `\nPermisos denegados:\n${result.denials.map((d) => `- ${d}`).join("\n")}\n` : "";
  appendFileSync(
    join(dir, `CW-${task.number}.log`),
    `\n===== ${new Date().toISOString()} error=${result.isError} turnos=${result.numTurns ?? "?"} PR=${result.prUrl ?? "ninguno"}\n` +
      `${result.text}\n${denials}`,
  );
}

export async function removeWorktree(repoRoot: string, task: Task): Promise<void> {
  const worktree = worktreeOf(repoRoot, task);
  if (!existsSync(worktree)) return;
  const result = await run("git", ["worktree", "remove", "--force", worktree], repoRoot);
  if (result.code !== 0) logError(task, `no se pudo borrar el worktree ${worktree}: ${result.stderr.trim()}`);
}
