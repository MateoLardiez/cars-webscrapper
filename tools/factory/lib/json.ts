/** Narrows unknown JSON (API and CLI output) by hand. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
