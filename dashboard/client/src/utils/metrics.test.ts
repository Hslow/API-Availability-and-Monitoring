import { beforeEach, describe, expect, it } from "vitest";
import { chk, ep, resetIds } from "../testUtils";
import {
  breachesForSummary, calcUptimePercent, detectSlaBreaches, filterByScope,
  indexChecks, scopeBounds, sliceBetween, summarise, toReportCheck, avgResponseMs,
} from "./metrics";

const NOW = Date.parse("2026-09-01T12:00:00Z");
const ago = (h: number) => NOW - h * 3_600_000;
beforeEach(resetIds);

describe("indexChecks", () => {
  it("groups by endpoint and sorts each list oldest -> newest", () => {
    const idx = indexChecks([chk(1, ago(1)), chk(2, ago(5)), chk(1, ago(9)), chk(1, ago(3))]);
    expect(idx.get(1)!.map(c => c.ts)).toEqual([ago(9), ago(3), ago(1)]);
    expect(idx.get(2)).toHaveLength(1);
  });
});

describe("sliceBetween (binary search)", () => {
  const list = indexChecks([1, 2, 3, 4, 5].map(h => chk(1, ago(h)))).get(1)!;
  it("includes both bounds", () => {
    expect(sliceBetween(list, ago(4), ago(2)).map(c => c.ts)).toEqual([ago(4), ago(3), ago(2)]);
  });
  it("returns empty when nothing falls inside", () => {
    expect(sliceBetween(list, ago(100), ago(90))).toEqual([]);
  });
});

describe("calcUptimePercent (FR3)", () => {
  it("is successful / total, rounded to 2 dp", () => {
    const list = indexChecks([chk(1, ago(1)), chk(1, ago(2)), chk(1, ago(3), false)]).get(1)!;
    expect(calcUptimePercent(list, "24h", NOW)).toBe(66.67);
  });
  it("ignores checks outside the window", () => {
    const list = indexChecks([chk(1, ago(1)), chk(1, ago(48), false)]).get(1)!;
    expect(calcUptimePercent(list, "24h", NOW)).toBe(100);
    expect(calcUptimePercent(list, "7d", NOW)).toBe(50);
  });
  it("returns null when there is no data", () => {
    expect(calcUptimePercent([], "24h", NOW)).toBeNull();
  });
  it("counts timeouts and 4xx/5xx as down, not just 5xx", () => {
    const list = indexChecks([chk(1, ago(1)), chk(1, ago(2), false, 10_000, "timeout"), chk(1, ago(3), false, 90, "4xx")]).get(1)!;
    expect(calcUptimePercent(list, "24h", NOW)).toBe(33.33);
  });
});

describe("avgResponseMs", () => {
  it("only averages successful checks (a refused connection's elapsed time is not a latency)", () => {
    const list = [chk(1, ago(1), true, 100), chk(1, ago(2), true, 300), chk(1, ago(3), false, 10_000, "timeout")];
    expect(avgResponseMs(list)).toBe(200);
  });
});

describe("detectSlaBreaches (FR5)", () => {
  const th = { maxResponseTimeMs: 200, minUptimePercent: 99 };
  it("flags slow endpoints", () => {
    const idx = indexChecks([chk(1, ago(1), true, 400), chk(1, ago(2), true, 500)]);
    expect(detectSlaBreaches([ep(1)], idx, th, "24h", NOW).map(x => x.kind)).toEqual(["response-time"]);
  });
  it("flags low uptime", () => {
    const idx = indexChecks([chk(1, ago(1)), chk(1, ago(2), false)]);
    expect(detectSlaBreaches([ep(1)], idx, th, "24h", NOW).some(x => x.kind === "uptime")).toBe(true);
  });
  it("reports nothing when within thresholds", () => {
    expect(detectSlaBreaches([ep(1)], indexChecks([chk(1, ago(1), true, 50)]), th, "24h", NOW)).toEqual([]);
  });
  it("ignores PAUSED endpoints so old failures don't raise alarms forever", () => {
    const idx = indexChecks([chk(1, ago(1), false), chk(1, ago(2), false)]);
    expect(detectSlaBreaches([ep(1, { enabled: false })], idx, th, "24h", NOW)).toEqual([]);
  });
});

describe("filterByScope (FR6)", () => {
  it("keeps only selected endpoints inside the inclusive local-date range", () => {
    const { fromMs, toMs } = scopeBounds({ from: "2026-08-31", to: "2026-09-01" });
    const idx = indexChecks([chk(1, fromMs + 1000), chk(2, fromMs + 1000), chk(1, fromMs - 1000), chk(1, toMs - 1000), chk(1, toMs + 1000)]);
    const out = filterByScope(idx, { endpointIds: [1], from: "2026-08-31", to: "2026-09-01", metrics: ["uptime"] });
    expect(out).toHaveLength(2);
    expect(out.every(c => c.endpointId === 1)).toBe(true);
  });
  it("ignores selected endpoints that have no data", () => {
    expect(filterByScope(new Map(), { endpointIds: [9], from: "2026-08-31", to: "2026-09-01", metrics: [] })).toEqual([]);
  });
});

describe("summarise + breachesForSummary + toReportCheck", () => {
  it("builds one row per endpoint and applies thresholds", () => {
    const scoped = [chk(1, ago(1), true, 600), chk(1, ago(2), true, 700), chk(1, ago(3), false)];
    const s = summarise([ep(1)], scoped);
    expect(s[0]).toMatchObject({ totalChecks: 3, failedChecks: 1, avgResponseMs: 650, maxResponseMs: 700 });
    expect(breachesForSummary(s, { maxResponseTimeMs: 500, minUptimePercent: 99 })).toHaveLength(2);
  });
  it("strips the dashboard-only `ts` field and keeps the classification for the report", () => {
    const out = toReportCheck(chk(1, ago(1), false, 90, "4xx"));
    expect(out).not.toHaveProperty("ts");
    expect(out.classification).toBe("4xx");
  });
});
