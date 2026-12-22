import { describe, expect, it } from "vitest";
import { counted } from "./counted";

describe("counted", () => {
  it("uses the plural for zero", () => {
    expect(counted(0, "auto", "autos")).toBe("0 autos");
  });

  it("uses the singular for exactly one", () => {
    expect(counted(1, "auto", "autos")).toBe("1 auto");
  });

  it("uses the plural for two or more", () => {
    expect(counted(2, "auto", "autos")).toBe("2 autos");
  });
});
