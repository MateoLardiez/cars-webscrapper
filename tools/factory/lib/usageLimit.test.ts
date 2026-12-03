import { describe, expect, it } from "vitest";
import { isUsageLimit } from "./usageLimit.ts";

describe("isUsageLimit", () => {
  it.each([
    ["You've hit your 5-hour limit · resets 3pm (America/Argentina/Buenos_Aires)", true],
    ["You've hit your weekly limit · resets Mon 9am", true],
    ["Claude AI usage limit reached|1764777600", true],
    ["Tests failed: 3 of 40", false],
  ])("%s -> %s", (text, expected) => {
    expect(isUsageLimit(true, text)).toBe(expected);
  });

  it("ignores runs that did not end with an error", () => {
    expect(isUsageLimit(false, "You've hit your 5-hour limit")).toBe(false);
  });
});
