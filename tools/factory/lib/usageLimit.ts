/**
 * Claude's usage limit ("You've hit your 5-hour limit · resets 3pm ..."). Not the agent's fault: the
 * dispatcher puts the task back in the queue and pauses instead of asking a human.
 */
const USAGE_LIMIT = /\bhit your (?:[\w-]+ )?limit\b|\busage limit\b/i;

/** Only a run that ended with an error counts, so an agent quoting the message does not pause the factory. */
export function isUsageLimit(isError: boolean, resultText: string): boolean {
  return isError && USAGE_LIMIT.test(resultText);
}
