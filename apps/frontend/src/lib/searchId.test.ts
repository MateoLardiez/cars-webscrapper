import { describe, expect, it } from "vitest";
import { parseSearchId } from "./searchId";

describe("parseSearchId", () => {
  it("accepts positive integers", () => {
    expect(parseSearchId("1")).toBe(1);
    expect(parseSearchId("42")).toBe(42);
  });

  it.each(["abc", "-1", "1.5", "0", "", "1e3", " 1", "0x10", "99999999999999999999"])(
    "rejects %j",
    (raw) => {
      expect(parseSearchId(raw)).toBeNull();
    },
  );

  it("rejects a missing id", () => {
    expect(parseSearchId(undefined)).toBeNull();
  });
});
