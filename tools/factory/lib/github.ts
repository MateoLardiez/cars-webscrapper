/** Calls to `gh` (pull requests) and `crysk status`. */
import { isRecord } from "./json.ts";
import { parseCryskStatus, parsePrChecks, type PrCheck, type PrSummary } from "./review.ts";
import { run } from "./shell.ts";
import { CRYSK } from "./versions.ts";

/** MERGEABLE, CONFLICTING or UNKNOWN. GitHub computes it lazily after a push, so UNKNOWN is retried a few times. */
export async function prMergeable(repoRoot: string, pr: number): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const result = await run("gh", ["pr", "view", String(pr), "--json", "mergeable", "--jq", ".mergeable"], repoRoot);
    const value = result.stdout.trim();
    if (value !== "UNKNOWN" || attempt >= 4) return value || "UNKNOWN";
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

export async function prState(repoRoot: string, pr: number): Promise<string> {
  const result = await run("gh", ["pr", "view", String(pr), "--json", "state", "--jq", ".state"], repoRoot);
  if (result.code !== 0) throw new Error(`gh pr view ${pr} failed: ${result.stderr.trim()}`);
  return result.stdout.trim(); // OPEN, MERGED or CLOSED
}

/**
 * The checks of the PR's last commit, and that commit's sha. Uses `statusCheckRollup` because the
 * factory's fine-grained token can read it. Throws if they cannot be read.
 */
export async function prChecks(repoRoot: string, pr: number): Promise<{ head: string; checks: PrCheck[] }> {
  const body = await ghJson(repoRoot, ["pr", "view", String(pr), "--json", "statusCheckRollup,headRefOid"]);
  if (!isRecord(body) || typeof body.headRefOid !== "string") throw new Error(`gh pr view ${pr} gave no head commit`);
  return { head: body.headRefOid, checks: parsePrChecks(body.statusCheckRollup) };
}

// Crysk caps a review at 90 min, so a wait gets a little more. Without a wait, the limit only has to
// cover the first download of the package by npx.
const CRYSK_WAIT_TIMEOUT_MS = 100 * 60 * 1000;
const CRYSK_TIMEOUT_MS = 5 * 60 * 1000;

/** `crysk status --json` for a PR. With `wait`, blocks until the running review ends (Crysk caps it at 90 min). */
export async function cryskStatus(repoRoot: string, pr: number, wait: boolean) {
  const args = ["-y", CRYSK, "status", "--pr", String(pr), "--json", ...(wait ? ["--wait"] : [])];
  const result = await run("npx", args, repoRoot, { timeoutMs: wait ? CRYSK_WAIT_TIMEOUT_MS : CRYSK_TIMEOUT_MS });
  try {
    return parseCryskStatus(JSON.parse(result.stdout));
  } catch {
    throw new Error(`crysk status --pr ${pr} gave no usable JSON (exit ${result.code}): ${result.stderr.trim().slice(-300)}`);
  }
}

/**
 * The open PR of a branch, if any: an agent cut short may have opened it without reporting it.
 * Throws if GitHub does not answer, so that null always means there is none.
 */
export async function findOpenPr(repoRoot: string, branch: string): Promise<string | null> {
  const body = await ghJson(repoRoot, ["pr", "list", "--head", branch, "--state", "open", "--json", "url"]);
  if (!Array.isArray(body)) throw new Error(`gh pr list --head ${branch} gave no list`);
  const first: unknown = body[0];
  if (first === undefined) return null;
  if (!isRecord(first) || typeof first.url !== "string") throw new Error(`gh pr list --head ${branch} gave a PR with no url`);
  return first.url;
}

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
export async function fetchRunPrs(repoRoot: string, branch: string, linkedUrl: string | null): Promise<PrSummary[]> {
  const fields = ["--json", "url,state,closedAt"];
  const ofBranch = await ghJson(repoRoot, ["pr", "list", "--head", branch, "--state", "all", ...fields]);
  const linked = linkedUrl ? await ghJson(repoRoot, ["pr", "view", linkedUrl, ...fields]) : null;
  return [...(Array.isArray(ofBranch) ? ofBranch : []), linked].flatMap(parsePrSummary);
}
