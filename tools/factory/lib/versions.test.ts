import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { planAgentRun } from "./agentProcess.ts";
import type { Task } from "./select.ts";
import { CRYSK, PLAYWRIGHT_MCP } from "./versions.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const task: Task = {
  id: "id",
  number: 1,
  title: "t",
  status: "to-do",
  priority: "low",
  labels: [],
  agentLabelId: null,
  humanLabelId: null,
};

describe("pinned packages", () => {
  it("are exact versions", () => {
    expect(CRYSK).toMatch(/^crysk@\d+\.\d+\.\d+$/);
    expect(PLAYWRIGHT_MCP).toMatch(/^@playwright\/mcp@\d+\.\d+\.\d+$/);
  });

  it("reach the agent's prompt and its browser server", () => {
    const { prompt, args } = planAgentRun(task, repoRoot, null, "haiku");
    expect(prompt).toContain(`npx -y ${CRYSK} skills load crysk-loop`);
    expect(prompt).toContain(`npx -y ${CRYSK} status --pr`);
    expect(args[args.indexOf("--mcp-config") + 1]).toContain(PLAYWRIGHT_MCP);
  });

  it("leave no unpinned npx package in the factory's sources", () => {
    const factory = new URL("../", import.meta.url);
    const lib = readdirSync(new URL("lib/", factory)).filter((name) => !name.includes(".test."));
    const files = ["agent-prompt.md", "dispatcher.ts", ...lib.map((name) => `lib/${name}`)];
    for (const file of files) {
      const source = readFileSync(new URL(file, factory), "utf8");
      expect(source, file).not.toMatch(/@latest|npx -y (?:crysk(?!@)|@playwright\/mcp(?!@))|"-y", "(?:crysk|@playwright)/);
    }
  });
});
