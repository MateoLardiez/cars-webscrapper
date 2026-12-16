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

export function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM"); // negative pid: the whole group (claude and its MCP servers, shells, ...)
  } catch {
    // already gone
  }
}

/** Runs a command and resolves with stdout even when it exits non-zero (some CLIs report through exit codes). */
export function run(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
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
