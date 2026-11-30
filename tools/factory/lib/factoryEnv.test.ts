import { describe, expect, it } from "vitest";
import { factoryEnv } from "./factoryEnv.ts";

describe("factoryEnv", () => {
  const env = factoryEnv(
    {
      PATH: "/usr/bin",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      SSH_AUTH_SOCK: "/run/user/1000/ssh",
      GH_TOKEN: "full-token",
      GITHUB_TOKEN: "full-token",
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      GIT_CONFIG_COUNT: "1",
    },
    "repo-token",
  );

  it("keeps ordinary variables", () => {
    expect(env.PATH).toBe("/usr/bin");
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1000/bus");
  });

  it("drops the SSH agent and Claude Code internals, and disables SSH", () => {
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(env.GIT_SSH_COMMAND).toBe("false");
  });

  it("uses only the repo-scoped token", () => {
    expect(env.GH_TOKEN).toBe("repo-token");
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("sends git over HTTPS with gh as the only credential helper", () => {
    expect(env.GIT_CONFIG_COUNT).toBe("3");
    expect([env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_VALUE_0]).toEqual(["url.https://github.com/.insteadOf", "git@github.com:"]);
    expect(env.GIT_CONFIG_VALUE_1).toBe("");
    expect(env.GIT_CONFIG_VALUE_2).toBe("!gh auth git-credential");
  });
});
