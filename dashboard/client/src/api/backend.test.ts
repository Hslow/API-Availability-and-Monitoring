import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BackendError, PAGE_SIZE, deriveName, fetchChecksPage, fetchEndpoints, isApiCheckRow,
  isApiEndpointRow, loadChecksRange, mapCheck, mapEndpoints, toApiDate,
  type ApiCheckRow, type ApiEndpointRow,
} from "./backend";
import { chk, resetIds } from "../testUtils";

beforeEach(resetIds);
afterEach(() => vi.unstubAllGlobals());

// Shapes copied from what the real backend returns (verified against GET /api/endpoints, /api/checks).
const epRow = (over: Partial<ApiEndpointRow> = {}): ApiEndpointRow => ({
  endpoint_id: 1, url: "https://jsonplaceholder.typicode.com/posts/1", http_method: "GET",
  check_interval: 300, enabled: 1, status_code: 200, response_time: 142,
  classification: "success", last_checked_at: "2026-11-17T08:25:04.000Z", ...over,
});
const checkRow = (over: Partial<ApiCheckRow> = {}): ApiCheckRow => ({
  check_id: 7, endpoint_id: 1, timestamp: "2026-11-17T08:25:04.000Z",
  status_code: 200, response_time: 142, classification: "success", ...over,
});

describe("deriveName", () => {
  it("shows host + path", () => {
    expect(deriveName("https://jsonplaceholder.typicode.com/posts/1")).toBe("jsonplaceholder.typicode.com/posts/1");
  });
  it("drops a bare '/' and trailing slashes, keeps a port", () => {
    expect(deriveName("https://example.com/")).toBe("example.com");
    expect(deriveName("http://localhost:5000/health/")).toBe("localhost:5000/health");
  });
  it("falls back to the raw text for something that is not a URL", () => {
    expect(deriveName("not a url")).toBe("not a url");
  });
});

describe("mapEndpoints", () => {
  it("converts snake_case rows and 0/1 booleans", () => {
    const [e] = mapEndpoints([epRow({ enabled: 0, check_interval: 60 })]);
    expect(e).toMatchObject({ id: 1, method: "GET", intervalSeconds: 60, enabled: false });
    expect(e.lastCheck).toMatchObject({ statusCode: 200, responseTimeMs: 142, isUp: true, classification: "success" });
  });
  it("lastCheck is null for an endpoint that has never been checked", () => {
    const [e] = mapEndpoints([epRow({ status_code: null, response_time: null, classification: null, last_checked_at: null })]);
    expect(e.lastCheck).toBeNull();
  });
  it("a timeout is NOT up and has no status code", () => {
    const [e] = mapEndpoints([epRow({ status_code: null, classification: "timeout" })]);
    expect(e.lastCheck).toMatchObject({ isUp: false, statusCode: null, classification: "timeout" });
  });
  it("de-duplicates an endpoint the backend's join returned twice (same-second checks)", () => {
    expect(mapEndpoints([epRow(), epRow()])).toHaveLength(1);
  });
  it("keeps display names unique: query string first, then #id", () => {
    const out = mapEndpoints([
      epRow({ endpoint_id: 1, url: "https://api.test/v1/items?type=a" }),
      epRow({ endpoint_id: 2, url: "https://api.test/v1/items?type=b" }),
      epRow({ endpoint_id: 3, url: "https://other.test/x" }),
      epRow({ endpoint_id: 4, url: "https://other.test/x" }),
    ]);
    expect(out.map(e => e.name)).toEqual(["api.test/v1/items?type=a", "api.test/v1/items?type=b", "other.test/x (#3)", "other.test/x (#4)"]);
  });
});

describe("mapCheck", () => {
  it("maps fields and derives isUp from the classification", () => {
    const c = mapCheck(checkRow({ classification: "4xx", status_code: 404 }));
    expect(c).toMatchObject({ id: 7, endpointId: 1, responseTimeMs: 142, isUp: false, classification: "4xx", statusCode: 404 });
    expect(c.ts).toBe(Date.parse("2026-11-17T08:25:04.000Z"));
  });
});

describe("runtime validation of the backend's JSON (NFR5)", () => {
  it("accepts the real shapes", () => {
    expect(isApiEndpointRow(epRow())).toBe(true);
    expect(isApiCheckRow(checkRow())).toBe(true);
    expect(isApiEndpointRow(epRow({ enabled: true }))).toBe(true);
  });
  it("rejects the OLD guessed contract (camelCase / isUp), so a mismatch is loud, not silent", () => {
    expect(isApiCheckRow({ id: 1, endpointId: 1, timestamp: "2026-01-01T00:00:00Z", statusCode: 200, responseTimeMs: 5, isUp: true })).toBe(false);
  });
  it("rejects an unknown classification and an unparseable timestamp", () => {
    expect(isApiCheckRow(checkRow({ classification: "weird" as never }))).toBe(false);
    expect(isApiCheckRow(checkRow({ timestamp: "garbage" }))).toBe(false);
  });
  it("fetchEndpoints throws a clear error naming the bad item", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [epRow(), { nope: true }] }));
    await expect(fetchEndpoints()).rejects.toThrow(/item #1 does not match/);
  });
});

describe("toApiDate", () => {
  it("is MySQL DATETIME text in UTC (no T, no Z, no millis)", () => {
    expect(toApiDate(Date.parse("2026-11-17T08:25:04.987Z"))).toBe("2026-11-17 08:25:04");
  });
});

describe("fetchChecksPage / errors", () => {
  it("builds the query the backend expects", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", f);
    await fetchChecksPage({ sinceMs: Date.parse("2026-11-16T00:00:00Z"), untilMs: Date.parse("2026-11-17T00:00:00Z"), offset: 5000 });
    const url = new URL(f.mock.calls[0][0] as string, "http://x");
    expect(url.pathname).toBe("/api/checks");
    expect(url.searchParams.get("start_date")).toBe("2026-11-16 00:00:00");
    expect(url.searchParams.get("end_date")).toBe("2026-11-17 00:00:00");
    expect(url.searchParams.get("limit")).toBe("5000");
    expect(url.searchParams.get("offset")).toBe("5000");
  });
  it("surfaces the backend's own error message, e.g. the rate limiter's 429", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false, status: 429, json: async () => ({ error: true, message: "Too many requests, please try again later" }),
    }));
    const err = await fetchChecksPage({ sinceMs: 0, offset: 0 }).catch(e => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err.status).toBe(429);
    expect(err.message).toMatch(/429.*Too many requests/);
  });
  it("still produces a useful message when the error body is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error("html"); } }));
    await expect(fetchEndpoints()).rejects.toThrow(/HTTP 502/);
  });
});

describe("loadChecksRange paging", () => {
  const page = (n: number) => Array.from({ length: n }, (_, i) => chk(1, 1_000_000 - i));

  it("keeps requesting pages (offset 0, 5000, 10000 ...) until a short page", async () => {
    const offsets: number[] = [];
    const sizes = [PAGE_SIZE, PAGE_SIZE, 120];
    const res = await loadChecksRange({
      sinceMs: 0, maxRows: 1_000_000,
      fetchPage: async r => { offsets.push(r.offset); return page(sizes[offsets.length - 1]); },
    });
    expect(offsets).toEqual([0, 5000, 10000]);
    expect(res.rows).toHaveLength(10_120);
    expect(res.truncated).toBe(false);
  });

  it("stops at maxRows and reports the data as truncated", async () => {
    const res = await loadChecksRange({ sinceMs: 0, maxRows: 7000, fetchPage: async () => page(PAGE_SIZE) });
    expect(res.rows).toHaveLength(7000);
    expect(res.truncated).toBe(true);
  });

  it("one short page means everything was loaded in a single request", async () => {
    const fetchPage = vi.fn().mockResolvedValue(page(3));
    const res = await loadChecksRange({ sinceMs: 0, maxRows: 100, fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(res.truncated).toBe(false);
  });

  it("propagates a failure part-way through instead of returning half the data as if complete", async () => {
    let n = 0;
    await expect(loadChecksRange({
      sinceMs: 0, maxRows: 100_000,
      fetchPage: async () => { if (++n === 2) throw new Error("backend died"); return page(PAGE_SIZE); },
    })).rejects.toThrow("backend died");
  });
});
