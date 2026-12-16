/** Reading a PR's CI checks before a merge, giving the running ones a limited time to end. */
import { prChecks } from "./github.ts";
import { summarizeChecks, type ChecksVerdict } from "./review.ts";

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_MS = 15 * 1000;

/** When each commit's checks were first seen running, so the limit also holds across polls. */
const runningSince = new Map<string, number>();

export type ChecksOutcome = { head: string; verdict: ChecksVerdict | { kind: "timeout"; names: string[] } };

/** The env var exists for the tests, which cannot wait 15 minutes. */
function timeoutMs(): number {
  return Number(process.env.FACTORY_CHECKS_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
}

/**
 * With `block`, waits until the checks end or their time is up. Without it, answers right away
 * (`running`) and the caller asks again later. Throws if the checks cannot be read.
 */
export async function ciChecks(repoRoot: string, pr: number, block: boolean): Promise<ChecksOutcome> {
  for (;;) {
    const { head, checks } = await prChecks(repoRoot, pr);
    const verdict = summarizeChecks(checks);
    if (verdict.kind !== "running") {
      runningSince.delete(head);
      return { head, verdict };
    }
    const since = runningSince.get(head) ?? Date.now();
    runningSince.set(head, since);
    const left = since + timeoutMs() - Date.now();
    if (left <= 0) {
      runningSince.delete(head);
      return { head, verdict: { kind: "timeout", names: verdict.names } };
    }
    if (!block) return { head, verdict };
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, left)));
  }
}
