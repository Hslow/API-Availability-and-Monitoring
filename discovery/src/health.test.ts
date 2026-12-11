import { describe, expect, it } from "vitest";
import { classify } from "./health.js";
import type { ProbeResult } from "./probe.js";

const ok = (code: number, ms = 50): ProbeResult => ({ responded: true, statusCode: code, ms });
const fail = (failure: ProbeResult["failure"]): ProbeResult => ({ responded: false, statusCode: null, ms: 10, failure });

describe("classify - strict endpoints (e.g. /health)", () => {
  it.each([[200], [201], [204], [301], [302]])("HTTP %i is up", code => {
    expect(classify("strict", ok(code), 1000).health).toBe("up");
  });
  it.each([[401], [403]])("HTTP %i means it is alive but needs a login: up, with a note", code => {
    expect(classify("strict", ok(code), 1000)).toEqual({ health: "up", note: "answers, but needs a login" });
  });
  it("HTTP 404 on a previously discovered endpoint is an error (the endpoint vanished)", () => {
    expect(classify("strict", ok(404), 1000)).toMatchObject({ health: "error", note: expect.stringContaining("404") });
  });
  it.each([[400], [429], [500], [502], [503]])("HTTP %i is an error", code => {
    expect(classify("strict", ok(code), 1000).health).toBe("error");
  });
  it("a correct answer slower than the limit is slow", () => {
    expect(classify("strict", ok(200, 1500), 1000)).toMatchObject({ health: "slow", note: expect.stringContaining("1500 ms") });
  });
  it("exactly at the limit is still up", () => {
    expect(classify("strict", ok(200, 1000), 1000).health).toBe("up");
  });
  it("an ERROR that is also slow stays an error", () => {
    expect(classify("strict", ok(500, 5000), 1000).health).toBe("error");
  });
});

describe("classify - '/' (alive mode: many APIs define no root route)", () => {
  it.each([[200], [404], [405]])("HTTP %i just proves the service is alive: up", code => {
    expect(classify("alive", ok(code), 1000)).toEqual({ health: "up", note: undefined });
  });
  it.each([[401], [403]])("HTTP %i is up too, and says why", code => {
    expect(classify("alive", ok(code), 1000)).toEqual({ health: "up", note: "answers, but needs a login" });
  });
  it("5xx is an error", () => {
    expect(classify("alive", ok(500), 1000)).toEqual({ health: "error", note: "HTTP 500" });
  });
});

describe("classify - nothing answered", () => {
  it.each([["refused", /refused/], ["timeout", /timeout/], ["reset", /reset/], ["not-http", /HTTP/], ["error", /error/]] as const)(
    "%s is down with a plain-language reason", (failure, re) => {
      const c = classify("strict", fail(failure), 1000);
      expect(c.health).toBe("down"); expect(c.note).toMatch(re);
    });
});
