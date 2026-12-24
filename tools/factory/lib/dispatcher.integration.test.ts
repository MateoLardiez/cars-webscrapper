/**
 * Runs the real dispatcher.ts against a temporary repo and HOME, a fake Kaneo over HTTP and fake
 * `gh`, `claude`, `npx` (crysk) and `notify-send` on the PATH. Nothing outside the temp folder changes.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DISPATCHER = fileURLToPath(new URL("../dispatcher.ts", import.meta.url));
const AGENT_PROMPT = fileURLToPath(new URL("../agent-prompt.md", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const TSX_CLI = createRequire(import.meta.url).resolve("tsx/cli");

const TITLE = "Crawl delay";
const BRANCH = "agent/CW-17-crawl-delay";
const PR_URL = "https://github.com/owner/repo/pull/36";

// ---------- fake executables (CommonJS: the temp folder has no package.json) ----------

const FAKE_GH = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(state));
const value = (flag) => args[args.indexOf(flag) + 1];
if (state.ghFails) { console.error("could not resolve host: github.com"); process.exit(1); }
const command = args[0] + " " + args[1];
if (command === "pr list") {
  const prs = state.prs.filter((pr) => pr.branch === value("--head"));
  const wanted = value("--state") === "open" ? prs.filter((pr) => pr.state === "OPEN") : prs;
  if (args.includes("--jq")) console.log(wanted[0] ? wanted[0].url : "");
  else console.log(JSON.stringify(wanted.map((pr) => ({ url: pr.url, state: pr.state, closedAt: pr.closedAt }))));
} else if (command === "pr view") {
  const pr = state.prs.find((candidate) => candidate.url === args[2] || candidate.url.endsWith("/" + args[2]));
  const fields = value("--json");
  if (fields === "statusCheckRollup,headRefOid") {
    const conclusion = state.ci || "SUCCESS";
    const check = conclusion === "RUNNING" ? { status: "IN_PROGRESS" } : { status: "COMPLETED", conclusion };
    const rollup = conclusion === "NONE" ? [] : [{ name: "Node", workflowName: "CI", ...check }];
    console.log(JSON.stringify({ headRefOid: "abc123", statusCheckRollup: rollup }));
  } else if (fields === "state") console.log(pr.state);
  else if (fields === "mergeable") console.log("MERGEABLE");
  else console.log(JSON.stringify({ url: pr.url, state: pr.state, closedAt: pr.closedAt }));
} else if (command === "pr diff") {
  console.log("tools/scrapling/pacing.py");
} else if (command === "pr merge") {
  state.prs[0].state = "MERGED";
  save();
}
`;

const FAKE_NPX = `#!/usr/bin/env node
const state = JSON.parse(require("fs").readFileSync(process.env.FAKE_STATE, "utf8"));
if (state.cryskHangs && process.argv.includes("--wait")) setTimeout(() => {}, 60000);
else console.log(JSON.stringify(state.cryskFixed
  ? { next_action: "done", unresolved_blocking: 0, findings: [] }
  : { next_action: "fix", unresolved_blocking: 1, findings: [] }));
`;

// Like the real agent: moves its task to in-progress first. Then it either hangs (to be cut) or ends.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs");
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const taskId = /\\(id \`([^\`]+)\`\\)/.exec(prompt)[1];
fs.appendFileSync(process.env.FAKE_PROMPTS, JSON.stringify(prompt) + "\\n");
(async () => {
  let state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
  // An agent that never got to start: no run file, and the task stays where it was.
  if (state.agentLeavesNoRunFile) {
    fs.rmSync("tools/factory/runs/CW-17.json");
    return console.log(JSON.stringify({ is_error: false, num_turns: 1, result: "PR_URL: none" }));
  }
  // The header keeps the fake Kaneo from spending a test's failure on the agent's own write.
  await fetch(process.env.KANEO_URL + "/api/task/status/" + taskId, { method: "PUT", headers: { "x-agent": "1" }, body: JSON.stringify({ status: "in-progress" }) });
  if (state.agentLocksRunFile) fs.chmodSync("tools/factory/runs/CW-17.json", 0o444);
  state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
  if (state.agentHangs) return setTimeout(() => {}, 60000);
  // Like an agent and an MCP server that do not end on SIGTERM. The file says both are ready for it.
  if (state.agentIgnoresSigterm) {
    process.on("SIGTERM", () => {});
    require("child_process").spawn("sh", ["-c", "trap '' TERM; : > \\"$FAKE_STATE.ready\\"; sleep 30"], { stdio: "ignore" });
    return setTimeout(() => {}, 30000);
  }
  if (state.agentHitsLimit) {
    return console.log(JSON.stringify({ is_error: true, num_turns: 1, result: "You've hit your 5-hour limit" }));
  }
  const pr = state.prs.find((candidate) => candidate.state === "OPEN");
  if (pr) { state.cryskFixed = true; fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(state)); }
  if (state.agentKilled) return process.kill(process.pid, "SIGKILL");
  const result = state.agentOmitsPrUrl ? "Listo." : "PR_URL: " + (pr ? pr.url : "none");
  console.log(JSON.stringify({ is_error: false, num_turns: 1, result }));
})();
`;

// ---------- fake Kaneo ----------

interface FakeTask {
  id: string;
  number: number;
  title: string;
  status: string;
  labels: string[];
}

interface Kaneo {
  tasks: FakeTask[];
  links: Record<string, { url: string; resourceType: string }[]>;
  /** Every write, e.g. "PUT /task/status/task-17 in-review". */
  writes: string[];
  comments: string[];
  /** How many labels fit in one related page, counted over all tasks. Unset: all in one page. */
  relatedPageSize?: number;
  /** Fails the next write with this "METHOD /path", once, e.g. "DELETE /label/task-17-agent-task/task". */
  failWrite?: string | undefined;
  /** The failed write is applied anyway, like a response that got lost. */
  failAfterApply?: boolean;
  /** The write with this "METHOD /path" never gets an answer. */
  hangWrite?: string;
}

function fakeKaneo(kaneo: Kaneo): Server {
  return createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/^\/api/, "").split("?")[0]!;
      const id = path.split("/").at(-1)!;
      const body = raw ? (JSON.parse(raw) as Record<string, string>) : {};
      const reply = (value: unknown): void => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(value));
      };

      if (request.method !== "GET") {
        kaneo.writes.push(`${request.method} ${path}${body.status ? ` ${body.status}` : ""}`);
        if (kaneo.hangWrite === `${request.method} ${path}`) return;
        const fails = !request.headers["x-agent"] && kaneo.failWrite === `${request.method} ${path}`;
        if (fails) {
          kaneo.failWrite = undefined;
          response.statusCode = 500;
          if (!kaneo.failAfterApply) return response.end("boom");
        }
        if (path === "/label") kaneo.tasks.find((task) => task.id === body.taskId)!.labels.push(body.name!);
        if (path.startsWith("/task/status/")) kaneo.tasks.find((task) => task.id === id)!.status = body.status!;
        if (path.startsWith("/comment/")) kaneo.comments.push(body.content!);
        if (path.startsWith("/external-link/")) {
          (kaneo.links[id] ??= []).push({ url: body.url!, resourceType: body.resourceType! });
        }
        if (request.method === "DELETE") {
          const labelId = path.split("/")[2]!;
          for (const task of kaneo.tasks) task.labels = task.labels.filter((name) => `${task.id}-${name}` !== labelId);
        }
        return reply({});
      }

      if (path.startsWith("/task/tasks/")) {
        // Like the real Kaneo: every related page repeats all the tasks, each with its share of the labels.
        const labels = kaneo.tasks.flatMap((task) =>
          task.labels.map((name) => ({ taskId: task.id, id: `${task.id}-${name}`, name })),
        );
        const size = kaneo.relatedPageSize ?? Math.max(labels.length, 1);
        const relatedPage = Number(new URL(request.url ?? "", "http://kaneo").searchParams.get("relatedPage") ?? 1);
        const inPage = labels.slice((relatedPage - 1) * size, relatedPage * size);
        const tasks = kaneo.tasks.map((task) => ({
          ...task,
          priority: "low",
          labels: inPage.filter((label) => label.taskId === task.id).map(({ id, name }) => ({ id, name })),
        }));
        const relatedTotalPages = Math.max(Math.ceil(labels.length / size), 1);
        return reply({ data: { columns: [{ tasks }] }, pagination: { totalPages: 1, relatedTotalPages } });
      }
      if (path.startsWith("/task-relation/")) return reply([]);
      if (path.startsWith("/external-link/")) return reply(kaneo.links[id] ?? []);
      if (path.startsWith("/comment/")) {
        return reply(kaneo.comments.map((content) => ({ content, createdAt: new Date().toISOString() })));
      }
      if (path.startsWith("/project/")) return reply({ workspaceId: "workspace" });
      return reply(kaneo.tasks.find((task) => task.id === id) ?? {});
    });
  });
}

// ---------- harness ----------

interface FakeState {
  prs: { url: string; branch: string; state: string; closedAt?: string }[];
  ghFails?: boolean;
  agentHangs?: boolean;
  /** The agent hangs, and neither it nor its own child ends on SIGTERM. */
  agentIgnoresSigterm?: boolean;
  /** The agent dies by a signal, like on its timeout. */
  agentKilled?: boolean;
  /** The agent's answer does not end with `PR_URL:`. */
  agentOmitsPrUrl?: boolean;
  /** The agent's run ends on Claude's usage limit. */
  agentHitsLimit?: boolean;
  agentLeavesNoRunFile?: boolean;
  /** The run file becomes read-only, so the run's failure cannot be written to it. */
  agentLocksRunFile?: boolean;
  cryskHangs?: boolean;
  cryskFixed?: boolean;
  /** Conclusion of the CI check, or RUNNING or NONE. Unset: SUCCESS. */
  ci?: string;
}

let root: string;
let repo: string;
let kaneo: Kaneo;
let server: Server;
let kaneoUrl: string;
let processes: ChildProcess[] = [];

const runsDir = (): string => join(repo, "tools", "factory", "runs");
const runFilePath = (): string => join(runsDir(), "CW-17.json");
const stateFile = (): string => join(root, "state.json");
const setState = (state: FakeState): void => writeFileSync(stateFile(), JSON.stringify(state));

function prompts(): string[] {
  const file = join(root, "prompts");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string);
}

function statusWrites(): string[] {
  return kaneo.writes.filter((write) => write.startsWith("PUT /task/status/")).map((write) => write.split(" ").at(-1)!);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "factory-e2e-"));
  repo = join(root, "repo");
  mkdirSync(runsDir(), { recursive: true });
  execFileSync("git", ["init", "--quiet", repo]);
  copyFileSync(AGENT_PROMPT, join(repo, "tools", "factory", "agent-prompt.md"));

  mkdirSync(join(root, "home", ".config", "factory"), { recursive: true });
  writeFileSync(join(root, "home", ".config", "factory", "kaneo.env"), "KANEO_API_KEY=test\n");
  writeFileSync(join(root, "home", ".config", "factory", "github.env"), "GH_TOKEN=test\n");

  mkdirSync(join(root, "bin"));
  const fakes = { gh: FAKE_GH, npx: FAKE_NPX, claude: FAKE_CLAUDE, "notify-send": "#!/usr/bin/env node\n" };
  for (const [name, source] of Object.entries(fakes)) {
    writeFileSync(join(root, "bin", name), source);
    chmodSync(join(root, "bin", name), 0o755);
  }
  setState({ prs: [] });

  kaneo = {
    tasks: [{ id: "task-17", number: 17, title: TITLE, status: "in-progress", labels: ["agent-task"] }],
    links: {},
    writes: [],
    comments: [],
  };
  server = fakeKaneo(kaneo);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake Kaneo has no port");
  kaneoUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  for (const child of processes) child.kill("SIGKILL");
  processes = [];
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

/**
 * `asInTerminal`: like `npx tsx dispatcher.ts` typed in a shell, in its own process group, so a signal
 * to the group is a Ctrl+C. npm and the tsx CLI both forward the signals they get.
 */
function startDispatcher(args: string[] = [], { asInTerminal = false } = {}) {
  if (asInTerminal) {
    mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
    symlinkSync(TSX_CLI, join(repo, "node_modules", ".bin", "tsx"));
  }
  // `npm exec` is what npx runs; `npx` itself is faked on this PATH.
  const [command, loader] = asInTerminal ? ["npm", ["exec", "--offline", "--", "tsx"]] : [process.execPath, ["--import", TSX]];
  const child = spawn(command, [...loader, DISPATCHER, ...args], {
    cwd: repo,
    detached: asInTerminal,
    env: {
      PATH: `${join(root, "bin")}${delimiter}${process.env.PATH}`,
      HOME: join(root, "home"),
      KANEO_URL: kaneoUrl,
      FAKE_STATE: stateFile(),
      FAKE_PROMPTS: join(root, "prompts"),
      FACTORY_CHECKS_TIMEOUT_MS: "200",
      // bash runs a single command in place of itself, so npm signals the tsx CLI directly (the worst case).
      npm_config_script_shell: "/bin/bash",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(child);
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const done = new Promise<{ code: number | null; output: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, output })),
  );
  return { child, done, output: () => output };
}

const dispatch = (...args: string[]) => startDispatcher(args).done;

function liveProcess(): number {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  processes.push(child);
  return child.pid!;
}

/** A pid no process has: one that already ended. */
function deadPid(): number {
  return Number(execFileSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).trim());
}

function recordRun(pid: number, startedAt = new Date()): void {
  writeFileSync(
    runFilePath(),
    JSON.stringify({
      taskNumber: 17,
      taskId: "task-17",
      taskTitle: TITLE,
      branch: BRANCH,
      worktree: join(root, "repo-worktrees", "CW-17"),
      pid,
      startedAt: startedAt.toISOString(),
    }),
  );
}

const openPr = { url: PR_URL, branch: BRANCH, state: "OPEN" };
const OLD_PR_URL = "https://github.com/owner/repo/pull/12";
/** Merged long before the run that was cut: the work of an earlier round of the same task. */
const oldPr = { url: OLD_PR_URL, branch: BRANCH, state: "MERGED", closedAt: "2020-01-01T00:00:00Z" };
const inAnHour = (): string => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const linkTo = (url: string) => ({ url, resourceType: "pull_request" });

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// ---------- tests ----------

describe("dispatcher: tasks left in-progress by a cut run", { timeout: 30_000 }, () => {
  it("with an open PR: moves it to in-review, sends an agent to the PR and merges it", async () => {
    recordRun(deadPid());
    setState({ prs: [openPr] });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(statusWrites()[0]).toBe("in-review");
    expect(kaneo.links["task-17"]).toEqual([{ url: PR_URL, resourceType: "pull_request" }]);
    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).toContain(`PR existente: ${PR_URL}`);
    expect(prompts()[0]).toContain(`git -C ${join(repo, "..", "repo-worktrees", "CW-17")} status`);
    expect(kaneo.tasks[0]!.status).toBe("done");
    expect(existsSync(runFilePath())).toBe(false);
  });

  it("without a PR: moves it back to to-do and an agent takes it again", async () => {
    recordRun(deadPid());

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(statusWrites()[0]).toBe("to-do");
    expect(kaneo.comments[0]).toContain("se cortó");
    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).toContain("PR existente: ninguno");
  });

  it("with a PR merged by hand: closes it as done", async () => {
    recordRun(deadPid());
    setState({ prs: [{ ...openPr, state: "MERGED", closedAt: inAnHour() }] });

    await dispatch();

    expect(statusWrites()).toEqual(["in-review", "done"]);
    expect(prompts()).toEqual([]);
  });

  it("ignores a PR closed before the cut run: the task goes back to to-do, not done", async () => {
    recordRun(deadPid());
    setState({ prs: [oldPr] });
    kaneo.links["task-17"] = [linkTo(OLD_PR_URL)];

    await dispatch();

    expect(statusWrites()[0]).toBe("to-do");
    expect(statusWrites()).not.toContain("done");
  });

  it("with an old PR still linked, settles the open one of the cut run", async () => {
    recordRun(deadPid());
    setState({ prs: [openPr, oldPr] });
    kaneo.links["task-17"] = [linkTo(OLD_PR_URL)];

    await dispatch();

    expect(statusWrites()[0]).toBe("in-review");
    expect(prompts()[0]).toContain(`PR existente: ${PR_URL}`);
  });

  it("recovers it when the pid now belongs to another process", async () => {
    recordRun(liveProcess(), new Date(Date.now() - 24 * 60 * 60 * 1000));

    await dispatch();

    expect(statusWrites()[0]).toBe("to-do");
  });

  it("leaves it alone while its agent is still running", async () => {
    recordRun(liveProcess());

    const { output } = await dispatch();

    expect(kaneo.writes).toEqual([]);
    expect(output).toContain("sigue vivo");
    expect(existsSync(runFilePath())).toBe(true);
  });

  it("leaves it alone without a run file: a human may be working on it", async () => {
    const { output } = await dispatch();

    expect(kaneo.writes).toEqual([]);
    expect(output).toContain("sin un agente registrado");
  });

  it("moves nothing when GitHub does not answer", async () => {
    recordRun(deadPid());
    setState({ prs: [openPr], ghFails: true });

    const { output } = await dispatch();

    expect(kaneo.writes).toEqual([]);
    expect(output).toContain("could not resolve host");
    expect(existsSync(runFilePath())).toBe(true);
  });

  it("only reports with --dry-run", async () => {
    recordRun(deadPid());
    setState({ prs: [openPr] });

    const { output } = await dispatch("--dry-run");

    expect(kaneo.writes).toEqual([]);
    expect(output).toContain("pasaría a in-review");
    expect(output).toContain("retomar el PR #36");
    expect(existsSync(runFilePath())).toBe(true);
  });

  it("drops the run file of a task that is no longer in progress, without moving it", async () => {
    kaneo.tasks[0]!.status = "done";
    recordRun(deadPid());

    await dispatch();

    expect(kaneo.writes).toEqual([]);
    expect(existsSync(runFilePath())).toBe(false);
  });

  it("recovers after the dispatcher and its agent are killed mid-run", async () => {
    kaneo.tasks[0]!.status = "to-do";
    setState({ prs: [], agentHangs: true });
    const first = startDispatcher();
    await waitFor(() => existsSync(runFilePath()) && kaneo.tasks[0]!.status === "in-progress");
    const { pid } = JSON.parse(readFileSync(runFilePath(), "utf8")) as { pid: number };

    // Like a power cut: neither process gets to clean up.
    first.child.kill("SIGKILL");
    process.kill(-pid, "SIGKILL");
    await first.done;
    await waitFor(() => !existsSync(`/proc/${pid}`));
    setState({ prs: [openPr] });
    kaneo.writes = [];

    await dispatch();

    expect(statusWrites()[0]).toBe("in-review");
    expect(kaneo.tasks[0]!.status).toBe("done");
  });

  it("recovers when the cut comes after the agent ended, while waiting for Crysk", async () => {
    kaneo.tasks[0]!.status = "to-do";
    setState({ prs: [openPr], cryskHangs: true });
    const first = startDispatcher();
    // The fake agent ends without moving its task to in-review, and the dispatcher waits on Crysk.
    await waitFor(() => kaneo.writes.some((write) => write.startsWith("POST /external-link/")));
    first.child.kill("SIGKILL");
    await first.done;
    setState({ prs: [openPr], cryskFixed: true });
    kaneo.writes = [];

    await dispatch();

    expect(statusWrites()).toEqual(["in-review", "done"]);
  });
});

/** Whether any process of the group is still there. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("dispatcher: a second Ctrl+C", { timeout: 30_000 }, () => {
  it("kills an agent that ignores SIGTERM and leaves its task for the next run", async () => {
    kaneo.tasks[0]!.status = "to-do";
    setState({ prs: [], agentIgnoresSigterm: true });
    const { child, output } = startDispatcher([], { asInTerminal: true });
    await waitFor(() => existsSync(`${stateFile()}.ready`) && existsSync(runFilePath()));
    const { pid } = JSON.parse(readFileSync(runFilePath(), "utf8")) as { pid: number };
    try {
      process.kill(-child.pid!, "SIGINT");
      await waitFor(() => output().includes("cerrando"));
      // The first Ctrl+C alone cuts nothing, however many times it gets forwarded.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(output()).not.toContain("corte inmediato");
      process.kill(-child.pid!, "SIGINT");

      // npm may end before the dispatcher does: wait for the whole foreground group.
      await waitFor(() => !groupAlive(child.pid!));
      await waitFor(() => !groupAlive(pid)).catch(() => {
        throw new Error(`the agent survived:\n${output()}`);
      });
      expect(kaneo.tasks[0]!.status).toBe("in-progress");
      expect(kaneo.tasks[0]!.labels).toContain("agent-task");
      expect(kaneo.comments).toEqual([]);
      expect(JSON.parse(readFileSync(runFilePath(), "utf8"))).not.toHaveProperty("failure");
    } finally {
      // Only left alive when the test fails.
      for (const group of [pid, child.pid!]) if (groupAlive(group)) process.kill(-group, "SIGKILL");
    }
  });
});

describe("dispatcher: an agent run that ends without PR_URL", { timeout: 30_000 }, () => {
  beforeEach(() => {
    kaneo.tasks[0]!.status = "to-do";
  });

  it("with an open PR on its branch: links it and settles it like a reported one", async () => {
    setState({ prs: [openPr], agentOmitsPrUrl: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.links["task-17"], output).toEqual([linkTo(PR_URL)]);
    expect(kaneo.tasks[0]!.status).toBe("done");
    expect(statusWrites()).not.toContain("to-do");
  });

  it("killed after opening the PR: links it and hands it to a human in in-review", async () => {
    setState({ prs: [openPr], agentKilled: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.links["task-17"], output).toEqual([linkTo(PR_URL)]);
    expect(kaneo.tasks[0]!.status).toBe("in-review");
    expect(statusWrites()).not.toContain("to-do");
    expect(kaneo.comments.join("\n")).toContain("Necesita revisión humana");
  });

  it("without an open PR: back to to-do without agent-task", async () => {
    setState({ prs: [oldPr], agentOmitsPrUrl: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.links["task-17"]).toBeUndefined();
    expect(kaneo.tasks[0]!.status).toBe("to-do");
    expect(kaneo.tasks[0]!.labels).not.toContain("agent-task");
  });
});

describe("dispatcher: GitHub does not answer", { timeout: 30_000 }, () => {
  beforeEach(() => {
    kaneo.tasks[0]!.status = "to-do";
  });

  it.each([
    ["an agent that reports no PR", { agentOmitsPrUrl: true }],
    ["a run cut by the usage limit", { agentHitsLimit: true }],
  ])("after %s: keeps the task in-progress for a later poll", async (_, agent) => {
    setState({ prs: [openPr], ghFails: true, ...agent });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.tasks[0]!.status, output).toBe("in-progress");
    expect(kaneo.tasks[0]!.labels).toContain("agent-task");
    expect(kaneo.comments).toEqual([]);
    expect(existsSync(runFilePath())).toBe(true);

    setState({ prs: [openPr], cryskFixed: true });
    kaneo.writes = [];

    await dispatch();

    expect(statusWrites()).toEqual(["in-review", "done"]);
  });

  it("with no run file to recover from: hands the task to a human, so it is not picked again", async () => {
    setState({ prs: [], ghFails: true, agentLeavesNoRunFile: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(statusWrites(), output).toEqual(["to-do"]);
    expect(kaneo.tasks[0]!.labels).not.toContain("agent-task");
    expect(kaneo.comments.join("\n")).toContain("`gh` falló");
    expect(output).toContain("could not resolve host");
  });

  it.each([
    ["without a linked PR", []],
    ["with a linked PR", [linkTo(PR_URL)]],
  ])("while settling a task in review %s: skips it and finishes the poll", async (_, links) => {
    kaneo.tasks[0]!.status = "in-review";
    kaneo.tasks.push({ id: "task-18", number: 18, title: "Other", status: "to-do", labels: ["agent-task"] });
    kaneo.links["task-17"] = links;
    setState({ prs: [openPr], ghFails: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(output).toContain("could not resolve host");
    expect(kaneo.tasks[0]!.status).toBe("in-review");
    expect(prompts(), output).toHaveLength(1);
    expect(prompts()[0]).toContain("task-18");
  });
});

describe("dispatcher: a failed run whose close waits for GitHub", { timeout: 30_000 }, () => {
  beforeEach(() => {
    kaneo.tasks[0]!.status = "to-do";
  });

  it.each([
    ["with its PR open", [openPr], "in-review", "Necesita revisión humana"],
    ["without a PR", [], "to-do", "Necesita humano"],
  ])("%s: once GitHub answers, a human takes it, and nothing is merged", async (_, prs, status, comment) => {
    // The agent is killed and GitHub is down when the run closes: the failure must be kept.
    setState({ prs: [openPr], agentKilled: true, ghFails: true });
    const first = await dispatch();
    expect(first.code, first.output).toBe(0);
    expect(kaneo.tasks[0]!.status).toBe("in-progress");
    expect(JSON.parse(readFileSync(runFilePath(), "utf8")).failure).toContain("killed by SIGKILL");

    setState({ prs, cryskFixed: true });
    kaneo.writes = [];
    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.tasks[0]!.status).toBe(status);
    expect(kaneo.tasks[0]!.labels).not.toContain("agent-task");
    expect(kaneo.comments.join("\n")).toContain(comment);
    expect(statusWrites()).not.toContain("done");
    expect(JSON.parse(readFileSync(stateFile(), "utf8")).prs.some((pr: { state: string }) => pr.state === "MERGED")).toBe(false);
    // Only the failed run's agent: the second poll must not send another one.
    expect(prompts()).toHaveLength(1);
    expect(existsSync(runFilePath())).toBe(false);
  });

  it("with its PR merged by hand meanwhile: done, without a human escalation", async () => {
    setState({ prs: [openPr], agentKilled: true, ghFails: true });
    await dispatch();

    setState({ prs: [{ ...openPr, state: "MERGED", closedAt: inAnHour() }] });
    kaneo.writes = [];
    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(statusWrites()).toEqual(["done"]);
    expect(kaneo.comments.join("\n")).not.toContain("Necesita");
    expect(prompts()).toHaveLength(1);
  });

  it("when Kaneo fails halfway through the handover: the next poll finishes it, and nothing is merged", async () => {
    setState({ prs: [openPr], agentKilled: true, ghFails: true });
    await dispatch();

    // The handover writes the status first, then removes agent-task: Kaneo fails on that removal.
    setState({ prs: [openPr], cryskFixed: true });
    kaneo.failWrite = "DELETE /label/task-17-agent-task/task";
    await dispatch();
    expect(kaneo.tasks[0]!.status).toBe("in-review");
    expect(kaneo.tasks[0]!.labels).toContain("agent-task");
    expect(existsSync(runFilePath())).toBe(true);

    kaneo.writes = [];
    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.tasks[0]!.labels).not.toContain("agent-task");
    expect(statusWrites()).not.toContain("done");
    expect(JSON.parse(readFileSync(stateFile(), "utf8")).prs[0].state).toBe("OPEN");
    expect(prompts()).toHaveLength(1);
    expect(existsSync(runFilePath())).toBe(false);
  });
});

describe("dispatcher: a handover that fails halfway", { timeout: 30_000 }, () => {
  const closeFilePath = (): string => join(runsDir(), "closes", "CW-17.json");
  const merged = (): boolean =>
    (JSON.parse(readFileSync(stateFile(), "utf8")) as FakeState).prs.some((pr) => pr.state === "MERGED");
  const WRITES = [
    "POST /comment/task-17",
    "PUT /task/status/task-17",
    "DELETE /label/task-17-agent-task/task",
    "POST /label",
  ];

  function expectHandedOver(status: string): void {
    expect(kaneo.tasks[0]!.status).toBe(status);
    expect(kaneo.tasks[0]!.labels).toEqual(["human-revision"]);
    expect(kaneo.comments).toHaveLength(1);
    expect(existsSync(closeFilePath())).toBe(false);
  }

  /** The first dispatch hits the failure; the second one must finish the handover. */
  async function failThenRetry(write: string): Promise<string> {
    kaneo.failWrite = write;
    const first = await dispatch();
    expect(kaneo.failWrite, first.output).toBeUndefined();
    expect(existsSync(closeFilePath()), first.output).toBe(true);

    const { code, output } = await dispatch();
    expect(code, output).toBe(0);
    return output;
  }

  it.each(WRITES)("back to to-do, failing %s: the next poll finishes it, with no other agent", async (write) => {
    kaneo.tasks[0]!.status = "to-do";

    await failThenRetry(write);

    expectHandedOver("to-do");
    expect(prompts()).toHaveLength(1);
    expect(existsSync(runFilePath())).toBe(false);
  });

  it.each(WRITES)("escalating after a run, failing %s: the next poll finishes it, with no merge", async (write) => {
    kaneo.tasks[0]!.status = "to-do";
    setState({ prs: [openPr], agentKilled: true });

    await failThenRetry(write);

    expectHandedOver("in-review");
    expect(merged()).toBe(false);
    expect(prompts()).toHaveLength(1);
    expect(existsSync(runFilePath())).toBe(false);
  });

  it.each(WRITES)("escalating a PR in review, failing %s: the next poll finishes it, with no merge", async (write) => {
    kaneo.tasks[0]!.status = "in-review";
    kaneo.links["task-17"] = [linkTo(PR_URL)];
    // No CI checks: the dispatcher escalates instead of merging. The next poll would find them passed.
    setState({ prs: [openPr], cryskFixed: true, ci: "NONE" });
    kaneo.failWrite = write;
    await dispatch();
    expect(existsSync(closeFilePath())).toBe(true);
    setState({ prs: [openPr], cryskFixed: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expectHandedOver("in-review");
    expect(merged()).toBe(false);
    expect(prompts()).toEqual([]);
  });

  it("does not post the comment again when only its response got lost", async () => {
    kaneo.tasks[0]!.status = "to-do";
    kaneo.failAfterApply = true;

    await failThenRetry("POST /comment/task-17");

    expectHandedOver("to-do");
  });

  it("only reports a pending handover with --dry-run", async () => {
    kaneo.tasks[0]!.status = "to-do";
    kaneo.failWrite = "POST /label";
    await dispatch();
    kaneo.writes = [];

    const { output } = await dispatch("--dry-run");

    expect(output).toContain("completaría su cierre pendiente");
    expect(kaneo.writes).toEqual([]);
    expect(existsSync(closeFilePath())).toBe(true);
  });

  it.each([
    ["with its PR reachable", false, "in-review"],
    ["with GitHub down", true, "to-do"],
  ])("when the run's failure cannot be written, %s: hands it to a human at once, with no merge", async (_, ghFails, status) => {
    kaneo.tasks[0]!.status = "to-do";
    setState({ prs: [openPr], agentKilled: true, agentLocksRunFile: true, ghFails });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(output).toContain("no pude guardar el fallo de la corrida");
    expectHandedOver(status);
    expect(merged()).toBe(false);
    expect(kaneo.comments[0]!.includes("`gh` falló")).toBe(ghFails);
  });

  it("keeps an agent-task that a human put back while only the human label was pending", async () => {
    kaneo.tasks[0]!.status = "to-do";
    kaneo.failWrite = "POST /label";
    await dispatch();
    kaneo.tasks[0]!.labels.push("agent-task");
    kaneo.writes = [];

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    // The handover only adds its label: the task is then free, and an agent takes it as asked.
    expect(kaneo.writes[0]).toBe("POST /label");
    expect(prompts(), output).toHaveLength(2);
  });

  it("keeps the progress of a handover when the dispatcher is killed in the middle of it", async () => {
    kaneo.tasks[0]!.status = "to-do";
    kaneo.hangWrite = "POST /label";
    const first = startDispatcher();
    await waitFor(() => kaneo.writes.includes("POST /label"));
    first.child.kill("SIGKILL");
    await first.done;

    const record = JSON.parse(readFileSync(closeFilePath(), "utf8")) as { applied: string[] };

    expect(record.applied).toEqual(["comment", "status", "agentLabel"]);
  });

  it("when the handover cannot be recorded: escalates anyway, with no merge", async () => {
    kaneo.tasks[0]!.status = "in-review";
    kaneo.links["task-17"] = [linkTo(PR_URL)];
    setState({ prs: [openPr], cryskFixed: true, ci: "NONE" });
    // A file where the folder goes: nothing can be written inside.
    writeFileSync(join(runsDir(), "closes"), "");

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(output).toContain("no pude guardar el cierre pendiente");
    expect(kaneo.tasks[0]!.status).toBe("in-review");
    expect(kaneo.tasks[0]!.labels).toEqual(["human-revision"]);
    expect(merged()).toBe(false);
  });
});

describe("dispatcher: CI checks before merging", { timeout: 30_000 }, () => {
  beforeEach(() => {
    kaneo.tasks[0]!.status = "to-do";
  });

  const escalation = (): string => kaneo.comments.find((comment) => comment.startsWith("Necesita revisión humana")) ?? "";

  it("with a failed check: sends one more agent, then escalates without merging", async () => {
    setState({ prs: [openPr], cryskFixed: true, ci: "FAILURE" });

    // First run implements; the next one finds the failed check and retakes the PR.
    await dispatch();
    expect(kaneo.tasks[0]!.status).toBe("in-review");
    expect(kaneo.tasks[0]!.labels).toContain("agent-task");
    await dispatch();

    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain(`PR existente: ${PR_URL}`);
    expect(escalation()).toContain("fallan checks de CI (Node)");
    expect(statusWrites()).not.toContain("done");
    expect(kaneo.tasks[0]!.labels).not.toContain("agent-task");
  });

  it.each([
    ["RUNNING", "no terminaron a tiempo"],
    ["NONE", "no tiene checks de CI"],
  ])("with checks %s: escalates without merging", async (ci, reason) => {
    setState({ prs: [openPr], cryskFixed: true, ci });

    const { output } = await dispatch();

    expect(escalation(), output).toContain(reason);
    expect(statusWrites()).not.toContain("done");
  });
});

describe("dispatcher: labels split over several related pages", { timeout: 30_000 }, () => {
  it("joins the labels of every page before choosing a task", async () => {
    kaneo.tasks[0]!.status = "to-do";
    kaneo.tasks[0]!.labels = ["human-revision", "milestone-1", "agent-task"];
    kaneo.relatedPageSize = 1;

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    // `agent-task` is only on page 3.
    expect(prompts(), output).toHaveLength(1);
    // `human-revision` is only on page 1: the later pages must not replace it.
    expect(kaneo.writes).toContain("DELETE /label/task-17-human-revision/task");
  });
});

describe("dispatcher: PRs handed to a human", { timeout: 30_000 }, () => {
  beforeEach(() => {
    kaneo.tasks[0]!.status = "in-review";
    kaneo.tasks[0]!.labels = ["human-revision"];
    kaneo.links["task-17"] = [linkTo(PR_URL)];
  });

  it("merged by hand: moves the task to done and drops human-revision", async () => {
    setState({ prs: [{ ...openPr, state: "MERGED" }] });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(statusWrites()).toEqual(["done"]);
    expect(kaneo.tasks[0]!.labels).not.toContain("human-revision");
  });

  it("still open: neither merges it nor sends an agent", async () => {
    setState({ prs: [openPr], cryskFixed: true });

    const { code, output } = await dispatch();

    expect(code, output).toBe(0);
    expect(kaneo.writes).toEqual([]);
    expect(prompts()).toEqual([]);
  });

  it("only reports with --dry-run", async () => {
    setState({ prs: [{ ...openPr, state: "MERGED" }] });

    const { output } = await dispatch("--dry-run");

    expect(kaneo.writes).toEqual([]);
    expect(output).toContain("pasaría a done");
  });
});
