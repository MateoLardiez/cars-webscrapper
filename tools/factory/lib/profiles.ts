/**
 * Which agent profile a task gets from its area labels: the specialized agent
 * (`.claude/agents/factory-<area>.md`), the folders it may change and its tools.
 * No I/O here, so the rules are easy to test.
 */

export const AREAS = ["backend", "frontend", "scrapling", "infra"] as const;
export type Area = (typeof AREAS)[number];

export function isArea(label: string): label is Area {
  return (AREAS as readonly string[]).includes(label);
}

/** What the agent may change, as shown in its prompt. Only infra may touch `.github/`. */
const AREA_SCOPE: Record<Area, string[]> = {
  backend: ["`apps/backend`", "`apps/shared`"],
  frontend: ["`apps/frontend`", "`apps/shared`"],
  scrapling: ["`tools/scrapling`", "`apps/shared`"],
  infra: [
    "`.github/`",
    "`tools/factory`",
    "`.crysk`",
    "Dockerfiles y `docker-compose*` en cualquier carpeta",
    "la config de la raíz (`package.json`, `tsconfig*`, `.gitignore`)",
  ],
};

/** Every agent gets these: files, git, PRs and the Crysk loop, package managers, docs and Kaneo. */
const BASE_TOOLS = [
  "Read",
  "Edit",
  "Write",
  "Glob",
  "Grep",
  "Bash(git *)",
  "Bash(gh pr create *)",
  "Bash(gh pr view *)",
  "Bash(gh pr list *)",
  // Why a CI check of the PR failed.
  "Bash(gh run view *)",
  // Crysk review loop: read the diff and review threads, post /crysk commands.
  "Bash(gh pr diff *)",
  "Bash(gh pr comment *)",
  "Bash(gh pr edit *)",
  "Bash(gh api *)",
  "Bash(npm *)",
  "Bash(npx *)",
  "Bash(uv *)",
  "Bash(cd *)",
  "Bash(ls *)",
  // Read-only filters. In a compound command (`npm ci 2>&1 | tail -3`) every part must be allowed,
  // so without these a piped command is denied as a whole.
  "Bash(tail *)",
  "Bash(head *)",
  "Bash(grep *)",
  "Bash(wc *)",
  "Bash(sort *)",
  "Bash(cat *)",
  "Bash(echo *)",
  "Bash(mkdir *)",
  "Bash(sleep *)", // waiting for the app to start
  // Running the app on the task's ports: an env var before the command does not match `npm *`.
  "Bash(PORT=* npm *)",
  "Bash(PORT=* npx *)",
  "Bash(BACKEND_URL=* npm *)",
  "Bash(BACKEND_URL=* npx *)",
  "WebFetch", // read docs (GET only)
  "mcp__kaneo",
];

/**
 * Calls to the app the agent runs locally. The URL has to come right after `curl`. Tasks get ports
 * 4000+N and 6000+N, hence the leading digit: a rule ending in `:*` means "this prefix, then a space",
 * so `localhost:*` never matches a port.
 */
const LOCAL_CURL = ["localhost", "127.0.0.1"].flatMap((host) => [`Bash(curl http://${host}:4*)`, `Bash(curl http://${host}:6*)`]);

const AREA_TOOLS: Record<Area, string[]> = {
  // A browser to open the app it runs and check the change works.
  frontend: ["mcp__browser", ...LOCAL_CURL],
  backend: LOCAL_CURL,
  // The internet: explore the sites, and check what the adapter extracts against the real page.
  scrapling: ["Bash(curl *)", "mcp__browser"],
  // Build images and validate compose files, but never run containers (docker run ≈ root on the host).
  infra: [
    "Bash(docker build *)",
    "Bash(docker compose config*)",
    "Bash(docker version*)",
    "Bash(docker compose version*)",
    "Bash(docker buildx version*)",
    "Bash(gh run list *)",
  ],
};

export interface Profile {
  /** Agent name for `claude --agent`, or null for the general agent (the shared prompt only). */
  agent: string | null;
  /** Human-readable list of what the agent may change, for the prompt. */
  scope: string;
  allowedTools: string[];
}

/**
 * Exactly one area label: that area's agent. Several: the general agent with the union of their
 * scopes and tools. None: the general agent on the whole repo except `.github/`, without docker.
 */
export function profileFor(labels: string[]): Profile {
  const areas = [...new Set(labels.filter(isArea))];
  // Without an area label: what agents had before areas existed (internet, browser), not docker.
  const toolAreas: Area[] = areas.length > 0 ? areas : ["frontend", "backend", "scrapling"];
  const allowedTools = [...new Set([...BASE_TOOLS, ...toolAreas.flatMap((area) => AREA_TOOLS[area])])];
  const scope =
    areas.length > 0 ? [...new Set(areas.flatMap((area) => AREA_SCOPE[area]))].join(", ") : "todo el repo, salvo `.github/`";
  const agent = areas.length === 1 ? `factory-${areas[0]}` : null;
  return { agent, scope, allowedTools };
}

/**
 * Folders whose PRs a human merges: `.github/` (a PR runs its own workflows with the repo secrets)
 * and `tools/factory/` (an agent must not change the rules that merge its own work).
 */
const HUMAN_MERGE_DIRS = [".github/", "tools/factory/"];

export function needsHumanMerge(changedFiles: string[]): boolean {
  return changedFiles.some((file) => HUMAN_MERGE_DIRS.some((dir) => file.startsWith(dir)));
}
