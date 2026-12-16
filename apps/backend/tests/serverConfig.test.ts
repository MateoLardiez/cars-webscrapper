import { describe, expect, it } from "vitest";
import { readServerConfig } from "../src/lib/serverConfig.js";

describe("readServerConfig", () => {
  it("defaults to port 3001 on the loopback interface", () => {
    expect(readServerConfig({})).toEqual({ port: 3001, host: "127.0.0.1" });
  });

  it("treats empty or blank values as missing", () => {
    expect(readServerConfig({ PORT: "", HOST: " " })).toEqual({ port: 3001, host: "127.0.0.1" });
  });

  it("uses the given port and host", () => {
    expect(readServerConfig({ PORT: "4000", HOST: "0.0.0.0" })).toEqual({
      port: 4000,
      host: "0.0.0.0",
    });
  });

  it.each(["1", "65535"])("accepts the limit %s", (value) => {
    expect(readServerConfig({ PORT: value }).port).toBe(Number(value));
  });

  it.each(["abc", "0", "65536", "-1", "3001.5", "1e3", "0x10"])("rejects PORT=%s", (value) => {
    expect(() => readServerConfig({ PORT: value })).toThrow(
      `Invalid PORT "${value}": expected an integer between 1 and 65535`,
    );
  });
});
