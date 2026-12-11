// @vitest-environment jsdom
/**
 * LIVE end-to-end test: mounts the real <App/> against a REAL running backend (MySQL + health
 * checks) and compares what the dashboard shows with independent SQL ground truth.
 *
 * Skipped unless LIVE_BACKEND_URL is set, so `npm test` stays fast and offline. The expected
 * values come from environment variables prepared by scripts/live-check.sh (which queries MySQL
 * directly, never through the dashboard's own code).
 *
 *   LIVE_BACKEND_URL=http://localhost:3000   (the backend; /reports is proxied to the report service)
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import App from "./App";

const BASE = process.env.LIVE_BACKEND_URL;
const num = (k: string) => Number(process.env[k]);

// Chart.js needs a real <canvas>; jsdom has none. Capture what would be drawn instead.
const chartProps: Array<{ data: { labels: string[]; datasets: Array<{ data: Array<number | null> }> } }> = [];
vi.mock("react-chartjs-2", () => ({ Line: (p: never) => { chartProps.push(p); return null; } }));

const blobs: Blob[] = [];

describe.skipIf(!BASE)("LIVE: dashboard against the real backend", () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => realFetch(new URL(String(input), BASE), init));
    URL.createObjectURL = (b: Blob) => { blobs.push(b); return "blob:test"; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
  });
  afterEach(cleanup);
  afterAll(() => vi.unstubAllGlobals());

  const card = (name: string) => screen.getByText(name).closest("article") as HTMLElement;
  const field = (c: HTMLElement, label: string) => within(c).getByText(label).nextElementSibling!.textContent!;
  const pct = (s: string) => Number(s.replace("%", ""));
  const loadedCount = () => Number(/([\d,]+) checks loaded/.exec(screen.getByRole("contentinfo").textContent!)![1].replace(/,/g, ""));

  it("shows every endpoint with the right state, names and numbers (24 h window)", async () => {
    render(<App />);
    await screen.findByText("api.example.com/status", {}, { timeout: 30_000 });

    // Duplicate host/path names are disambiguated (3 endpoints share localhost:5000/health)
    const healthy = card("localhost:5000/health (#2)");
    const notFound = card("localhost:5000/this-page-does-not-exist");
    const unreachable = card("api.example.com/status");
    const paused = card("localhost:5000/health?paused=1");
    const never = card("localhost:5000/health?never=1");

    expect(within(healthy).getByText("UP")).toBeTruthy();
    expect(within(notFound).getByText("DOWN")).toBeTruthy();
    expect(within(notFound).getByText("4xx \u00B7 HTTP 404")).toBeTruthy();
    expect(within(unreachable).getByText("DOWN")).toBeTruthy();
    expect(within(unreachable).getByText("timeout")).toBeTruthy();
    expect(within(paused).getByText("PAUSED")).toBeTruthy();            // enabled = 0 in the backend
    expect(within(never).getByText("NO DATA")).toBeTruthy();            // registered, never checked

    // The number on screen must equal an independent SQL calculation.
    await waitFor(() => expect(Math.abs(pct(field(healthy, "Uptime (24h)")) - num("EXPECT_EP2_UPTIME_24H"))).toBeLessThan(0.6));
    expect(pct(field(notFound, "Uptime (24h)"))).toBe(0);
    expect(pct(field(unreachable, "Uptime (24h)"))).toBe(0);
    // ABSOLUTE-time sanity (not just self-consistency): the backend checks this endpoint every
    // 30 s, so its newest check must be recent. A timezone bug that shifts times by the UTC
    // offset would make this read "8 h ago" and trigger the "no check received" warning.
    expect(field(healthy, "Last check")).toMatch(/^\d+s ago$|^[01] min ago$/);
    expect(within(healthy).queryByText(/No check received/)).toBeNull();
    expect(within(healthy).getByText(/every 30s/)).toBeTruthy();
    expect(within(never).getByText(/every 24 h/)).toBeTruthy();
  }, 60_000);

  it("a report that reaches back 10 days loads the missing history, and its CSV matches SQL row-for-row", async () => {
    render(<App />);
    await screen.findByText("api.example.com/status", {}, { timeout: 30_000 });
    const before = loadedCount();                                       // only ~24 h so far
    expect(before).toBeLessThan(num("EXPECT_TOTAL_30D") / 4);

    fireEvent.click(screen.getByRole("button", { name: "Reports" }));
    fireEvent.click(screen.getByLabelText(/localhost:5000\/health \(#2\)/));
    fireEvent.click(screen.getByLabelText(/localhost:5000\/this-page-does-not-exist/));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: process.env.REPORT_FROM } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: process.env.REPORT_TO } });

    blobs.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Generate CSV" }));
    await screen.findByText(/CSV report downloaded/, {}, { timeout: 60_000 });
    const expected = num("EXPECT_CSV_ROWS");
    expect(screen.getByRole("status").textContent).toContain(`(${expected} checks)`);

    const csv = (await blobs[0].text()).replace("\uFEFF", "").trim().split(/\r?\n/);
    expect(csv[0]).toContain("Result");
    expect(csv.length - 1).toBe(expected);                              // header + one line per check
    const body = csv.slice(1);
    expect(body.every(l => l.includes("localhost:5000/health (#2)") || l.includes("this-page-does-not-exist"))).toBe(true);
    // Timestamps in the file must lie inside the user's LOCAL day range (UTC+8 here).
    const times = body.map(l => Date.parse(l.split(",")[0].replace(/"/g, "")));
    expect(Math.min(...times)).toBeGreaterThanOrEqual(num("EXPECT_FROM_UTC_MS"));
    expect(Math.max(...times)).toBeLessThanOrEqual(num("EXPECT_TO_UTC_MS"));
    expect(loadedCount()).toBeGreaterThan(before);                      // history was really extended

    blobs.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Generate PDF" }));
    await waitFor(() => expect(blobs.length).toBe(1), { timeout: 60_000 });
    const head = new Uint8Array(await blobs[0].arrayBuffer()).slice(0, 5);
    expect(String.fromCharCode(...head)).toBe("%PDF-");
  }, 180_000);

  it("7-day and 30-day windows load the full history and match SQL uptime", async () => {
    render(<App />);
    await screen.findByText("api.example.com/status", {}, { timeout: 30_000 });
    const sel = screen.getByLabelText(/Window/);

    fireEvent.change(sel, { target: { value: "30d" } });
    await waitFor(() => expect(loadedCount()).toBeGreaterThanOrEqual(num("EXPECT_TOTAL_30D") - 16), { timeout: 60_000 });
    const healthy = () => card("localhost:5000/health (#2)");
    await waitFor(() => expect(Math.abs(pct(field(healthy(), "Uptime (30d)")) - num("EXPECT_EP2_UPTIME_30D"))).toBeLessThan(0.1), { timeout: 30_000 });

    fireEvent.change(sel, { target: { value: "7d" } });
    await waitFor(() => expect(Math.abs(pct(field(healthy(), "Uptime (7d)")) - num("EXPECT_EP2_UPTIME_7D"))).toBeLessThan(0.1));
  }, 180_000);

  it("Latency & SLA tab: breaches reflect the data, and the chart receives the right points", async () => {
    render(<App />);
    await screen.findByText("api.example.com/status", {}, { timeout: 30_000 });
    fireEvent.click(screen.getByRole("button", { name: /Latency & SLA/ }));
    await screen.findByText(/SLA breaches \(/);
    expect(screen.getAllByText(/Uptime 0% is below 99.5% \(24h\)/).length).toBeGreaterThanOrEqual(2);   // 404 page + unreachable host
    // Paused endpoint (98% history, but disabled) must NOT raise a breach
    expect(screen.queryByText("localhost:5000/health?paused=1", { selector: "strong" })).toBeNull();

    const last = chartProps[chartProps.length - 1];
    expect(last.data.datasets).toHaveLength(2);                          // response time + SLA limit line
    expect(last.data.labels.length).toBeGreaterThan(250);                // ~24 h of 5-min checks
    expect(last.data.datasets[0].data.length).toBe(last.data.labels.length);
  }, 60_000);
});
