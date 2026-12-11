import { describe, expect, it } from "vitest";
import { DEFAULT_SCAN_PORTS, LOOPBACK_HOSTS, loadConfig, parsePortSpec } from "./config.js";

describe("parsePortSpec", () => {
  it("handles single ports, ranges, spaces, duplicates and sorts", () => {
    expect(parsePortSpec("5000, 80,3000-3002,80")).toEqual([80, 3000, 3001, 3002, 5000]);
  });
  it.each(["", " , ", "abc", "80-", "-80", "0", "70000", "90-80", "1-2-3", "3000-99999"])("rejects %j", bad => {
    expect(() => parsePortSpec(bad)).toThrow(/SCAN_PORTS/);
  });
  it("refuses an absurdly large list", () => {
    expect(() => parsePortSpec("1-65535")).toThrow(/narrow/);
  });
  it("the default list is valid and focused on development ports", () => {
    const p = parsePortSpec(DEFAULT_SCAN_PORTS);
    expect(p).toContain(3000); expect(p).toContain(8080); expect(p).not.toContain(22); expect(p).not.toContain(445);
  });
});

describe("loadConfig", () => {
  it("defaults to a 30-second cycle, like the earlier system", () => {
    const c = loadConfig({});
    expect(c.intervalMs).toBe(30_000);
    expect(c.port).toBe(4100);
    expect(c.historySize).toBe(120);
  });
  it("reads overrides", () => {
    const c = loadConfig({ PORT: "4200", INTERVAL_SECONDS: "60", SCAN_PORTS: "3000-3010", SLOW_MS: "250" });
    expect(c).toMatchObject({ port: 4200, intervalMs: 60_000, slowMs: 250 });
    expect(c.scanPorts).toHaveLength(11);
  });
  it.each([["INTERVAL_SECONDS", "5"], ["INTERVAL_SECONDS", "abc"], ["PORT", "0"], ["CHECK_TIMEOUT_MS", "10"]])(
    "rejects %s=%s with a readable message", (k, v) => {
      expect(() => loadConfig({ [k]: v })).toThrow(new RegExp(k));
    });
  it("SAFETY: the only hosts are loopback, and no setting can add another", () => {
    expect([...LOOPBACK_HOSTS]).toEqual(["127.0.0.1", "::1"]);
    const c = loadConfig({ HOST: "192.168.1.5", TARGET_HOST: "example.com", SCAN_HOSTS: "10.0.0.0/8" });
    expect(Object.keys(c)).not.toContain("host");
    expect(JSON.stringify(c)).not.toMatch(/192\.168|example\.com|10\.0\.0/);
  });
});
