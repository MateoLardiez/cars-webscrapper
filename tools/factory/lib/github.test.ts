import { beforeEach, describe, expect, it, vi } from "vitest";
import { findOpenPr } from "./github.ts";
import { run } from "./shell.ts";

vi.mock("./shell.ts", () => ({ run: vi.fn() }));

describe("findOpenPr", () => {
  beforeEach(() => {
    vi.mocked(run).mockReset();
  });

  it("returns null only when gh answers with an empty list", async () => {
    vi.mocked(run).mockResolvedValueOnce({ code: 0, stdout: "[]", stderr: "" });
    expect(await findOpenPr("/repo", "agent/CW-1-x")).toBeNull();
  });

  it("rejects when gh times out, so a timeout is never read as 'there is no PR'", async () => {
    vi.mocked(run).mockRejectedValueOnce(new Error("gh pr list --head agent/CW-1-x no terminó en 120 s"));
    await expect(findOpenPr("/repo", "agent/CW-1-x")).rejects.toThrow(/no terminó/);
  });
});
