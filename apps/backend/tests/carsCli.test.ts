import { describe, expect, it, vi } from "vitest";
import { carsCli } from "../src/services/search/extractorClient.js";

const execFile = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({ execFile }));

describe("carsCli", () => {
  it("gives the signal to the child process, so aborting kills it", async () => {
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, { stdout: "{}" }));
    const { signal } = new AbortController();

    await carsCli(signal)(["sites"]);

    expect(execFile.mock.calls[0]?.[2]).toMatchObject({ signal });
  });
});
