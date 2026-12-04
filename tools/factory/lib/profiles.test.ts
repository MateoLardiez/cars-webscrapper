import { describe, expect, it } from "vitest";
import { needsHumanMerge, profileFor } from "./profiles.ts";

describe("profileFor", () => {
  it("uses the area's agent when the task has exactly one area label", () => {
    const profile = profileFor(["agent-task", "frontend"]);
    expect(profile.agent).toBe("factory-frontend");
    expect(profile.scope).toBe("`apps/frontend`, `apps/shared`");
  });

  it("gives the browser to frontend, and no internet", () => {
    const tools = profileFor(["frontend"]).allowedTools;
    expect(tools).toContain("mcp__browser");
    expect(tools).toContain("Bash(curl http://localhost:4*)");
    expect(tools).not.toContain("Bash(curl *)");
  });

  it("gives backend only local curl, no browser", () => {
    const tools = profileFor(["backend"]).allowedTools;
    expect(tools).toContain("Bash(curl http://localhost:4*)");
    expect(tools).not.toContain("mcp__browser");
    expect(tools).not.toContain("Bash(curl *)");
  });

  it("gives scrapling the internet and the browser", () => {
    const tools = profileFor(["scrapling"]).allowedTools;
    expect(tools).toContain("Bash(curl *)");
    expect(tools).toContain("mcp__browser");
  });

  it("lets infra build images and touch .github, but not run containers", () => {
    const profile = profileFor(["infra"]);
    expect(profile.scope).toContain("`.github/`");
    expect(profile.allowedTools).toContain("Bash(docker build *)");
    expect(profile.allowedTools.some((tool) => tool.startsWith("Bash(docker run"))).toBe(false);
  });

  it("uses the general agent with the union of scopes and tools for several areas", () => {
    const profile = profileFor(["backend", "frontend"]);
    expect(profile.agent).toBeNull();
    expect(profile.scope).toBe("`apps/backend`, `apps/shared`, `apps/frontend`");
    expect(profile.allowedTools).toContain("mcp__browser");
    expect(profile.allowedTools).not.toContain("Bash(docker build *)");
  });

  it("uses the general agent on the whole repo except .github, with internet and browser but no docker, when there is no area", () => {
    const profile = profileFor(["agent-task"]);
    expect(profile.agent).toBeNull();
    expect(profile.scope).toBe("todo el repo, salvo `.github/`");
    expect(profile.allowedTools).toEqual(expect.arrayContaining(["Bash(curl *)", "mcp__browser"]));
    expect(profile.allowedTools).not.toContain("Bash(docker build *)");
  });

  it("allows local curl on the backend and frontend ports of the tasks", () => {
    // A trailing `:*` means "this prefix, then a space", so `localhost:*` never matched a port.
    const tools = profileFor(["backend"]).allowedTools;
    for (const host of ["localhost", "127.0.0.1"]) {
      expect(tools).toEqual(expect.arrayContaining([`Bash(curl http://${host}:4*)`, `Bash(curl http://${host}:6*)`]));
    }
    expect(tools.filter((tool) => tool.startsWith("Bash(curl") && tool.endsWith(":*)"))).toEqual([]);
  });

  it("every profile keeps the base tools", () => {
    for (const labels of [["frontend"], ["backend"], ["scrapling"], ["infra"], []]) {
      expect(profileFor(labels).allowedTools).toEqual(expect.arrayContaining(["Read", "Bash(git *)", "Bash(gh pr list *)", "Bash(tail *)", "Bash(sleep *)", "mcp__kaneo"]));
    }
  });
});

describe("needsHumanMerge", () => {
  it.each([
    [[".github/workflows/crysk.yml", "README.md"], true],
    [["tools/factory/dispatcher.ts"], true],
    [["apps/backend/src/index.ts", "tools/scrapling/cars_cli.py"], false],
    [["docs/.github-notes.md"], false],
  ])("%j -> %s", (files, expected) => {
    expect(needsHumanMerge(files)).toBe(expected);
  });
});
