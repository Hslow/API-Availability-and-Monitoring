// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiCheckRow, ApiEndpointRow } from "../api/backend";
import { useMonitoringData } from "./useMonitoringData";

/* A fake backend that behaves like the real one: /api/checks is NEWEST FIRST, supports
 * start_date / end_date (MySQL DATETIME text, UTC), limit (max 5000) and offset. */
interface Fake { endpoints: ApiEndpointRow[]; checks: ApiCheckRow[]; failing: boolean; log: URL[] }
const utc = (s: string) => Date.parse(s.replace(" ", "T") + "Z");
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString();   // DB resolution = 1 s
let nextCheckId = 1;
const row = (ms: number, over: Partial<ApiCheckRow> = {}): ApiCheckRow => ({
  check_id: nextCheckId++, endpoint_id: 1, timestamp: iso(ms), status_code: 200, response_time: 120, classification: "success", ...over,
});
const endpointRow: ApiEndpointRow = {
  endpoint_id: 1, url: "https://api.test/ping", http_method: "GET", check_interval: 60, enabled: 1,
  status_code: 200, response_time: 120, classification: "success", last_checked_at: iso(Date.now()),
};

function install(fake: Fake) {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "http://backend.test");
    fake.log.push(url);
    if (fake.failing) return { ok: false, status: 503, json: async () => ({ error: true, message: "Service Unavailable" }) };
    if (url.pathname === "/api/endpoints") return { ok: true, json: async () => fake.endpoints };
    if (url.pathname === "/api/checks") {
      const q = url.searchParams;
      let rows = [...fake.checks];
      if (q.get("start_date")) rows = rows.filter(r => Date.parse(r.timestamp) >= utc(q.get("start_date")!));
      if (q.get("end_date")) rows = rows.filter(r => Date.parse(r.timestamp) <= utc(q.get("end_date")!));
      rows.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp) || b.check_id - a.check_id);
      const limit = Math.min(Number(q.get("limit") ?? 500), 5000), offset = Number(q.get("offset") ?? 0);
      return { ok: true, json: async () => rows.slice(offset, offset + limit) };
    }
    throw new Error("unexpected " + input);
  }));
}
const checkCalls = (f: Fake) => f.log.filter(u => u.pathname === "/api/checks");

let fake: Fake;
const H = 3_600_000;
beforeEach(() => {
  nextCheckId = 1;
  const now = Date.now();
  // 12,000 checks spread over the last 20 hours -> needs 3 pages (5000 + 5000 + 2000)
  fake = { endpoints: [endpointRow], checks: Array.from({ length: 12_000 }, (_, i) => row(now - i * 6_000)), failing: false, log: [] };
  install(fake);
});
afterEach(() => vi.unstubAllGlobals());

const settle = (r: { current: { loading: boolean } }) => waitFor(() => expect(r.current.loading).toBe(false));

describe("useMonitoringData against a backend that returns newest-first pages", () => {
  it("first load pages through ALL rows in the window (not just the default 500)", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    expect(result.current.checkCount).toBe(12_000);
    expect(result.current.byEndpoint.get(1)).toHaveLength(12_000);
    expect(checkCalls(fake).map(u => u.searchParams.get("offset"))).toEqual(["0", "5000", "10000"]);
    expect(result.current.endpoints[0]).toMatchObject({ id: 1, name: "api.test/ping", enabled: true });
    expect(result.current.truncated).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps each endpoint's list sorted oldest -> newest", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    const list = result.current.byEndpoint.get(1)!;
    expect(list.every((c, i) => i === 0 || list[i - 1].ts <= c.ts)).toBe(true);
  });

  it("later polls fetch only NEW rows, not the whole history again", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    const before = checkCalls(fake).length;
    fake.checks.push(...Array.from({ length: 10 }, (_, i) => row(Date.now() + i * 1000)));
    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(result.current.checkCount).toBe(12_010));
    const incremental = checkCalls(fake).slice(before);
    expect(incremental).toHaveLength(1);                                  // one small request, not 3 pages
    expect(Date.now() - utc(incremental[0].searchParams.get("start_date")!)).toBeLessThan(5 * 60_000);
    expect(result.current.byEndpoint.get(1)).toHaveLength(12_010);        // overlap rows were de-duplicated
  });

  it("a failed poll keeps the last good data and flags it stale; a later success clears it (FR9, NFR3)", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    fake.failing = true;
    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(result.current.error).toMatch(/503.*Service Unavailable/));
    expect(result.current.isStale).toBe(true);
    expect(result.current.checkCount).toBe(12_000);
    expect(result.current.endpoints).toHaveLength(1);
    fake.failing = false;
    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.isStale).toBe(false);
  });

  it("a backend that is down at start-up shows an error, not a crash or fake data", async () => {
    fake.failing = true;
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    expect(result.current.error).toBeTruthy();
    expect(result.current.isStale).toBe(false);          // nothing old to show
    expect(result.current.checkCount).toBe(0);
  });

  it("ensureHistory loads ONLY the missing older slice and is a no-op when already covered", async () => {
    const now = Date.now();
    fake.checks.push(...Array.from({ length: 3_000 }, (_, i) => row(now - 2 * 24 * H - i * 10_000)));   // 2-2.35 days ago
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H));
    await settle(result);
    expect(result.current.checkCount).toBe(12_000);
    const before = checkCalls(fake).length;

    let snap!: Awaited<ReturnType<typeof result.current.ensureHistory>>;
    await act(async () => { snap = await result.current.ensureHistory(now - 4 * 24 * H); });
    expect(result.current.checkCount).toBe(15_000);
    const ext = checkCalls(fake).slice(before);
    expect(ext).toHaveLength(1);
    expect(ext[0].searchParams.get("end_date")).toBeTruthy();             // bounded above: does not re-fetch what it already has
    expect(snap.coverageStartMs).toBeLessThanOrEqual(now - 4 * 24 * H + 1);

    const again = checkCalls(fake).length;
    await act(async () => { await result.current.ensureHistory(now - 3 * 24 * H); });
    expect(checkCalls(fake).length).toBe(again);                          // already covered -> no request
  });

  it("widening the window (24h -> 7d) triggers the older-slice fetch automatically", async () => {
    const now = Date.now();
    fake.checks.push(...Array.from({ length: 500 }, (_, i) => row(now - 3 * 24 * H - i * 60_000)));
    const { result, rerender } = renderHook(({ h }) => useMonitoringData(1e9, h), { initialProps: { h: 24 * H } });
    await settle(result);
    rerender({ h: 7 * 24 * H });
    await waitFor(() => expect(result.current.checkCount).toBe(12_500));
  });

  it("when the cap is hit it keeps the NEWEST rows and says so (never pretends it is complete)", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H, 6_000));
    await settle(result);
    expect(result.current.truncated).toBe(true);
    expect(result.current.checkCount).toBe(6_000);
    const list = result.current.byEndpoint.get(1)!;
    expect(list[list.length - 1].ts).toBeGreaterThan(Date.now() - 60_000);       // newest present
    expect(result.current.coverageStartMs!).toBeGreaterThan(Date.now() - 24 * H); // honest about the shorter coverage
  });

  it("survives React StrictMode's development double-mount without duplicating data", async () => {
    const { result } = renderHook(() => useMonitoringData(1e9, 24 * H), { wrapper: StrictMode });
    await settle(result);
    await waitFor(() => expect(result.current.checkCount).toBe(12_000));
    expect(result.current.byEndpoint.get(1)).toHaveLength(12_000);
  });
});
