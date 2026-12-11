import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { buildCsv } from "./generators/csv.js";
import { buildPdf } from "./generators/pdf.js";
import type { ReportPayload } from "./types.js";

const payload: ReportPayload = {
  scope: { endpointIds: [1], from: "2026-08-25", to: "2026-09-01", metrics: ["uptime", "avgResponse", "slaBreaches"] },
  thresholds: { maxResponseTimeMs: 200, minUptimePercent: 99 },
  endpoints: [{ id: 1, name: "Users API", url: "https://x/users" }],
  checks: [
    { id: 1, endpointId: 1, timestamp: "2026-08-30T10:00:00Z", statusCode: 200, responseTimeMs: 120, isUp: true, classification: "success" },
    { id: 2, endpointId: 1, timestamp: "2026-08-30T10:30:00Z", statusCode: 503, responseTimeMs: 5000, isUp: false, classification: "5xx" },
  ],
  summary: [{ endpointId: 1, endpointName: "Users API", uptimePercent: 50, avgResponseMs: 120, maxResponseMs: 120, totalChecks: 2, failedChecks: 1 }],
  breaches: [{ endpointId: 1, endpointName: "Users API", kind: "uptime", message: "Uptime 50% is below 99%" }],
  generatedAt: "2026-09-01T12:00:00Z",
};

describe("generators", () => {
  it("CSV has a header and one row per check (FR8)", () => {
    const lines = buildCsv(payload).replace("\uFEFF", "").trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Endpoint");
    expect(lines[0]).toContain("Result");
    expect(lines[1]).toContain("Users API");
    expect(lines[2]).toContain("DOWN");
    expect(lines[2]).toContain("5xx");           // the backend's failure class is carried into the export
  });
  it("PDF is a real PDF document (FR7)", async () => {
    const pdf = await buildPdf(payload);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  });
});

describe("PDF layout with many / long endpoint names (regression)", () => {
  const names = Array.from({ length: 40 }, (_, i) => `very-long-subdomain-${i}.internal.example-company.com/api/v2/customers/orders/status`);
  const endpoints = names.map((name, i) => ({ id: i + 1, name, url: "https://" + name }));
  const big: ReportPayload = {
    ...payload,
    scope: { ...payload.scope, endpointIds: endpoints.map(e => e.id) },
    endpoints,
    summary: endpoints.map(e => ({ endpointId: e.id, endpointName: e.name, uptimePercent: 99.1, avgResponseMs: 210, maxResponseMs: 900, totalChecks: 8640, failedChecks: 12 })),
  };
  const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;

  it("wrapped rows get their own height and the table continues onto more pages (rows used to overlap)", async () => {
    expect(pageCount(await buildPdf(big))).toBeGreaterThanOrEqual(3);
  });
  it("a normal small report is still a single page", async () => {
    expect(pageCount(await buildPdf(payload))).toBe(1);
  });
});

describe("HTTP routes", () => {
  let base = ""; let close: () => void = () => {};
  beforeAll(() => new Promise<void>(resolve => {
    const server = createApp().listen(0, () => {
      base = `http://localhost:${(server.address() as AddressInfo).port}`;
      close = () => server.close(); resolve();
    });
  }));
  afterAll(() => close());

  const post = (path: string, body: unknown) => fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  it("POST /reports/pdf returns a PDF", async () => {
    const r = await post("/reports/pdf", payload);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/pdf");
  });
  it("POST /reports/csv returns CSV", async () => {
    const r = await post("/reports/csv", payload);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/csv");
  });
  it("does not allow other websites to call it from a browser (no CORS headers)", async () => {
    const r = await fetch(base + "/health", { headers: { Origin: "https://evil.example" } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("rejects an empty scope with HTTP 400", async () => {
    const r = await post("/reports/pdf", { ...payload, scope: { ...payload.scope, endpointIds: [] } });
    expect(r.status).toBe(400);
  });
});
