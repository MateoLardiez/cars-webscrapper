import { spawn } from "node:child_process";

/** Set once in main(): the environment of every child process, reaching GitHub only through the repo-scoped token (lib/factoryEnv.ts). */
let childEnv: NodeJS.ProcessEnv = {};

export function setChildEnv(env: NodeJS.ProcessEnv): void {
  childEnv = env;
}

export function getChildEnv(): NodeJS.ProcessEnv {
  return childEnv;
}

/**
 * Children run in their own process group (`detached`), so a Ctrl+C in the terminal reaches only the
 * dispatcher, which decides: the first one stops taking tasks and lets running work finish, the
 * second one kills every child group and exits.
 */
export const childGroups = new Set<number>();

/** Time a group gets between SIGTERM and SIGKILL. */
export const KILL_GRACE_MS = 5 * 1000;

/** Default limit of `run`: long enough for gh, git and notify-send, short enough not to block the poll. */
export const DEFAULT_RUN_TIMEOUT_MS = 2 * 60 * 1000;

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal); // negative pid: the whole group (claude and its MCP servers, shells, ...)
  } catch {
    // already gone
  }
}

/**
 * Asks the whole group to end with SIGTERM, then sends SIGKILL after `graceMs`, for processes that
 * ignore SIGTERM. The timer is not unref'd, so the SIGKILL happens even if nothing else is pending.
 */
export function killGroup(pid: number, graceMs: number = KILL_GRACE_MS): void {
  signalGroup(pid, "SIGTERM");
  setTimeout(() => signalGroup(pid, "SIGKILL"), graceMs);
}

/** Time the groups get between SIGTERM and SIGKILL when the dispatcher is about to exit. */
export const EXIT_GRACE_MS = 2 * 1000;

/** `node -e` script of the backup killer. Arguments: the delay in ms, then the group ids. */
const KILL_LATER = `
const [delay, ...pids] = process.argv.slice(1);
setTimeout(() => {
  for (const pid of pids) try { process.kill(-pid, "SIGKILL"); } catch {}
}, Number(delay));
`;

/**
 * `killGroup` for every group right before `process.exit`, which drops pending timers. The wait blocks
 * the event loop on purpose: no callback runs, so the dispatcher never sees its agents end and does
 * not close their tasks as failed.
 *
 * A blocked process cannot acknowledge a signal to the `tsx` CLI, which then SIGKILLs it: another
 * Ctrl+C, or npm forwarding the same one, does that. So a detached process also sends the SIGKILL.
 */
export function killGroupsBeforeExit(pids: ReadonlySet<number>): void {
  if (pids.size === 0) return;
  for (const pid of pids) signalGroup(pid, "SIGTERM");
  const args = ["-e", KILL_LATER, String(EXIT_GRACE_MS), ...[...pids].map(String)];
  spawn(process.execPath, args, { detached: true, stdio: "ignore", env: {} }).unref();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, EXIT_GRACE_MS);
  for (const pid of pids) signalGroup(pid, "SIGKILL");
}

export interface RunOptions {
  /** After this long the group is killed and `run` rejects. */
  timeoutMs?: number;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a command and resolves with stdout even when it exits non-zero (some CLIs report through exit
 * codes). Rejects if the command cannot start or does not finish within `timeoutMs`: callers must not
 * read a rejection as a result, e.g. a gh timeout is not "there is no PR".
 */
export function run(
  cmd: string,
  args: string[],
  cwd: string,
  { timeoutMs = DEFAULT_RUN_TIMEOUT_MS }: RunOptions = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const pid = child.pid;
    if (pid !== undefined) childGroups.add(pid);
    let stdout = "";
    let stderr = "";
    let settled = false;
    // Settles once: a killed command may still emit "close" later, and that must not resolve twice.
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    // Not waiting for "close": a grandchild that kept the pipes open would hold it back past the limit.
    const timer = setTimeout(() => {
      if (pid !== undefined) killGroup(pid);
      settle(() => reject(new Error(`${cmd} ${args.join(" ")} no terminó en ${timeoutMs / 1000} s`)));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => settle(() => reject(error))); // the command could not start at all
    child.on("close", (code) => {
      if (pid !== undefined) childGroups.delete(pid);
      settle(() => resolve({ code: code ?? 1, stdout, stderr }));
    });
  });
}
