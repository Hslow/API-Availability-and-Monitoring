import { describe, expect, it } from "vitest";
import { localKey, monitoredKeys, monitorUrl } from "./urls";
import { endpoint, service } from "./testData";

describe("monitorUrl", () => {
  it("uses the literal loopback address, never the word localhost", () => {
    expect(monitorUrl(service({ port: 3000, host: "127.0.0.1" }), endpoint({ path: "/health" }))).toBe("http://127.0.0.1:3000/health");
  });
  it("brackets an IPv6 loopback service", () => {
    expect(monitorUrl(service({ port: 8080, host: "::1" }), endpoint({ path: "/" }))).toBe("http://[::1]:8080/");
  });
});

describe("localKey / monitoredKeys", () => {
  it("treats localhost, 127.0.0.1 and [::1] spellings of the same endpoint as equal", () => {
    const k = localKey("http://127.0.0.1:3000/health");
    expect(localKey("http://localhost:3000/health")).toBe(k);
    expect(localKey("http://[::1]:3000/health/")).toBe(k);
  });
  it("ignores remote and https URLs", () => {
    expect(localKey("https://example.com/health")).toBeNull();
    expect(localKey("http://192.168.1.5:3000/")).toBeNull();
    expect(localKey("https://localhost:3000/")).toBeNull();
    expect(localKey("not a url")).toBeNull();
  });
  it("distinguishes ports and paths", () => {
    expect(localKey("http://localhost:3000/a")).not.toBe(localKey("http://localhost:3001/a"));
    expect(localKey("http://localhost:3000/a")).not.toBe(localKey("http://localhost:3000/b"));
  });
  it("builds a set from registered URLs", () => {
    const s = monitoredKeys(["http://localhost:3000/health", "https://example.com/"]);
    expect(s.size).toBe(1);
  });
});
