/**
 * Pure decisions about an agent's pull request, from `crysk status --pr <n> --json` and its CI checks.
 * No I/O here, so the rules are easy to test.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export interface CryskFinding {
  id: string;
  severity: string; // BLOCKER, CRITICAL, WARNING or SUGGESTION
  blocking: boolean;
  needsReply: boolean;
}

export interface CryskStatus {
  /** wait, review, triage, fix, recheck, override-or-fix or done. */
  nextAction: string;
  unresolvedBlocking: number;
  findings: CryskFinding[];
}

export function parseCryskStatus(raw: unknown): CryskStatus {
  if (!isRecord(raw) || typeof raw.next_action !== "string") {
    throw new Error("Unexpected crysk status: missing next_action");
  }
  const findings = Array.isArray(raw.findings) ? raw.findings : [];
  return {
    nextAction: raw.next_action,
    unresolvedBlocking: typeof raw.unresolved_blocking === "number" ? raw.unresolved_blocking : 0,
    findings: findings.flatMap((finding: unknown) =>
      isRecord(finding) && typeof finding.id === "string"
        ? [
            {
              id: finding.id,
              severity: typeof finding.severity === "string" ? finding.severity : "UNKNOWN",
              blocking: finding.blocking === true,
              needsReply: finding.needs_reply === true,
            },
          ]
        : [],
    ),
  };
}

export type ReviewAction =
  | { kind: "wait" }
  | { kind: "fix" }
  | { kind: "merge"; openSuggestions: string[] }
  | { kind: "escalate"; reason: string };

/**
 * What to do with a pull request given its Crysk status.
 *
 * - A review still running: wait (or escalate if the agent already finished its loop).
 * - No unresolved blocking finding and the loop is closed (`done`), or the agent already ran its
 *   loop: merge. Minor findings left unanswered never block; they are reported.
 * - Unresolved findings before the agent ran: send the agent to fix them.
 * - Blocking findings left after the agent ran: escalate to a human.
 */
export function decideReview(status: CryskStatus, agentAlreadyRan: boolean): ReviewAction {
  if (status.nextAction === "wait") {
    return agentAlreadyRan
      ? { kind: "escalate", reason: "la revisión de Crysk no terminó a tiempo" }
      : { kind: "wait" };
  }
  if (status.unresolvedBlocking === 0 && (status.nextAction === "done" || agentAlreadyRan)) {
    const openSuggestions = status.findings
      .filter((finding) => !finding.blocking && finding.needsReply)
      .map((finding) => `${finding.id} (${finding.severity})`);
    return { kind: "merge", openSuggestions };
  }
  if (!agentAlreadyRan) return { kind: "fix" };
  return {
    kind: "escalate",
    reason:
      `Crysk sigue con ${status.unresolvedBlocking} hallazgo(s) bloqueante(s) sin resolver ` +
      `después del loop del agente (next_action: ${status.nextAction})`,
  };
}

export interface PrCheck {
  name: string;
  /** The Actions workflow it belongs to; empty for a commit status. */
  workflow: string;
  state: "passed" | "failed" | "running" | "skipped";
}

function checkState(raw: Record<string, unknown>): PrCheck["state"] {
  // A commit status has `state`; a check run has `status` and, once completed, `conclusion`.
  if (typeof raw.state === "string") {
    if (raw.state === "SUCCESS") return "passed";
    return raw.state === "PENDING" || raw.state === "EXPECTED" ? "running" : "failed";
  }
  if (raw.status !== "COMPLETED") return "running";
  if (raw.conclusion === "SKIPPED") return "skipped";
  // Anything else (cancelled, timed out, action required...) is not a pass.
  return raw.conclusion === "SUCCESS" || raw.conclusion === "NEUTRAL" ? "passed" : "failed";
}

/** The `statusCheckRollup` of `gh pr view --json`. Throws on a shape it does not know. */
export function parsePrChecks(raw: unknown): PrCheck[] {
  if (!Array.isArray(raw)) throw new Error("Unexpected PR checks: statusCheckRollup is not a list");
  return raw.map((check: unknown) => {
    const name = isRecord(check) ? (check.name ?? check.context) : undefined;
    if (!isRecord(check) || typeof name !== "string") throw new Error("Unexpected PR checks: a check has no name");
    return { name, workflow: typeof check.workflowName === "string" ? check.workflowName : "", state: checkState(check) };
  });
}

export type ChecksVerdict =
  | { kind: "passed" }
  | { kind: "failed"; names: string[] }
  | { kind: "running"; names: string[] }
  | { kind: "none" };

/** Crysk's own checks are not CI: `decideReview` already judges its review. */
function isCryskCheck(check: PrCheck): boolean {
  return check.workflow === "Crysk Review" || check.name === "crysk" || check.name.startsWith("crysk/");
}

/** One failure is enough, even with others still running. Skipped checks verified nothing. */
export function summarizeChecks(checks: PrCheck[]): ChecksVerdict {
  const ci = checks.filter((check) => !isCryskCheck(check) && check.state !== "skipped");
  const namesIn = (state: PrCheck["state"]): string[] => ci.filter((check) => check.state === state).map((check) => check.name);
  const failed = namesIn("failed");
  if (failed.length > 0) return { kind: "failed", names: failed };
  const running = namesIn("running");
  if (running.length > 0) return { kind: "running", names: running };
  return ci.length > 0 ? { kind: "passed" } : { kind: "none" };
}

/** "https://github.com/owner/repo/pull/3" -> 3. */
export function prNumberFromUrl(url: string): number | null {
  const match = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
  return match?.[1] ? Number(match[1]) : null;
}

export interface PrSummary {
  url: string;
  /** OPEN, MERGED or CLOSED. */
  state: string;
  /** When it was merged or closed. */
  closedAt: string | null;
}

/** A task reopened after an earlier PR has several: the newest is the one that counts. */
export function newestPrUrl(urls: string[]): string | null {
  const sorted = [...urls].sort((a, b) => (prNumberFromUrl(b) ?? 0) - (prNumberFromUrl(a) ?? 0));
  return sorted[0] ?? null;
}

/**
 * The pull request of a run that started at `since`: an open one, or one merged or closed after that.
 * One closed before belongs to an earlier round of the task, and must not settle this one.
 */
export function runPrUrl(prs: PrSummary[], since: string): string | null {
  const open = prs.filter((pr) => pr.state === "OPEN");
  const closedSince = prs.filter((pr) => pr.closedAt !== null && Date.parse(pr.closedAt) >= Date.parse(since));
  return newestPrUrl((open.length > 0 ? open : closedSince).map((pr) => pr.url));
}
