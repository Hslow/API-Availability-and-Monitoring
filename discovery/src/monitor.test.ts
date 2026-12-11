import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { identifyService } from "./discovery.js";
import { Monitor, type StatusView } from "./monitor.js";
import { scanLoopback } from "./scanner.js";
import { freePort, json, listenHttp, listenRawTcp, sleep, testConfig, type Started } from "./testHelpers.js";

const html = "<!doctype html><html><body>app</body></html>";
const handlers = {
  api: (q: { url?: string }, res: import("node:http").ServerResponse) =>
    q.url === "/health" ? json(res, 200, { status: "ok" }) : (res.writeHead(404, { "Content-Type": "text/html" }), res.end("Cannot GET")),
  failing: (q: { url?: string }, res: import("node:http").ServerResponse) =>
    q.url === "/health" ? json(res, 500, { status: "broken" }) : json(res, 200, { name: "failing-api" }),
  slow: async (q: { url?: string }, res: import("node:http").ServerResponse) => {
    if (q.url === "/health") await sleep(450);
    json(res, q.url === "/health" ? 200 : 404, {});
  },
  wall: (_q: unknown, res: import("node:http").ServerResponse) => json(res, 401, { error: "login" }),
  spa: (_q: unknown, res: import("node:http").ServerResponse) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(html); },
};

let api: Started, failing: Started, slow: Started, wall: Started, spa: Started, tcp: Started, closedPort: number;
beforeAll(async () => {
  [api, failing, slow, wall, spa] = await Promise.all([
    listenHttp(handlers.api), listenHttp(handlers.failing), listenHttp(handlers.slow), listenHttp(handlers.wall), listenHttp(handlers.spa),
  ]);
  tcp = await listenRawTcp(); closedPort = await freePort();
});
afterAll(async () => { for (const s of [api, failing, slow, wall, spa, tcp]) await s.close(); });

const ports = () => [api.port, failing.port, slow.port, wall.port, spa.port, tcp.port, closedPort];
const svc = (st: StatusView, port: number) => st.services.find(s => s.port === port)!;
const ep = (st: StatusView, port: number, path: string) => svc(st, port).endpoints.find(e => e.path === path)!;

describe("Monitor: first cycle", () => {
  it("discovers and classifies a mix of real local services", async () => {
    const m = new Monitor(testConfig({ scanPorts: ports() }), 4100);
    await m.runCycle();
    const st = m.getStatus();

    expect(st.services.map(s => s.port)).toEqual([api.port, failing.port, slow.port, wall.port, spa.port].sort((a, b) => a - b));
    expect(st.services.find(s => s.port === tcp.port)).toBeUndefined();          // raw TCP ignored
    expect(st.services.find(s => s.port === closedPort)).toBeUndefined();

    expect(svc(st, api.port)).toMatchObject({ kind: "api", health: "up" });
    expect(ep(st, api.port, "/health")).toMatchObject({ health: "up", statusCode: 200, uptimePercent: 100, checks: 1 });
    expect(ep(st, api.port, "/")).toMatchObject({ health: "up", statusCode: 404 });  // alive mode: 404 on / is fine

    expect(svc(st, failing.port).health).toBe("error");
    expect(ep(st, failing.port, "/health")).toMatchObject({ health: "error", note: "HTTP 500" });
    expect(ep(st, failing.port, "/")).toMatchObject({ health: "up" });               // the program itself is running

    expect(ep(st, slow.port, "/health")).toMatchObject({ health: "slow" });
    expect(ep(st, slow.port, "/health").note).toMatch(/slower than/);

    expect(svc(st, wall.port).endpoints.map(e => e.path)).toEqual(["/"]);
    expect(ep(st, wall.port, "/").health).toBe("up");
    expect(svc(st, spa.port)).toMatchObject({ kind: "web", health: "up" });
    expect(svc(st, spa.port).endpoints).toHaveLength(1);

    expect(st.summary).toMatchObject({ services: 5, down: 0 });
    expect(st.summary.endpoints).toBe(st.summary.up + st.summary.slow + st.summary.error + st.summary.down);
    expect(st.lastScan).toMatchObject({ portsScanned: 7, portsOpen: 6 });
    expect(st.intervalSeconds).toBe(30);
  });

  it("never lists its own port", async () => {
    const m = new Monitor(testConfig({ scanPorts: ports() }), api.port);
    await m.runCycle();
    expect(m.getStatus().services.find(s => s.port === api.port)).toBeUndefined();
  });

  it("an open non-HTTP port is identified once, not on every cycle", async () => {
    const identify = vi.fn(identifyService);
    const m = new Monitor(testConfig({ scanPorts: [tcp.port] }), 4100, { identify });
    await m.runCycle(); await m.runCycle(); await m.runCycle();
    expect(identify).toHaveBeenCalledTimes(1);
  });

  it("a known service is not re-identified every cycle either", async () => {
    const identify = vi.fn(identifyService);
    const m = new Monitor(testConfig({ scanPorts: [api.port] }), 4100, { identify });
    await m.runCycle(); await m.runCycle();
    expect(identify).toHaveBeenCalledTimes(1);
  });
});

describe("Monitor: a service crashes and comes back", () => {
  it("DOWN while it is gone, UP again afterwards, with honest uptime", async () => {
    const mine = await listenHttp(handlers.api);
    const m = new Monitor(testConfig({ scanPorts: [mine.port] }), 4100);
    await m.runCycle();
    expect(ep(m.getStatus(), mine.port, "/health").health).toBe("up");

    await mine.close();                                                 // the API crashes
    await m.runCycle();
    const down = ep(m.getStatus(), mine.port, "/health");
    expect(down).toMatchObject({ health: "down", statusCode: null, ms: null });
    expect(down.note).toMatch(/refused/);
    expect(svc(m.getStatus(), mine.port).health).toBe("down");
    expect(m.getStatus().summary.down).toBe(2);                         // "/" and "/health"

    const again = await listenHttp(handlers.api, mine.port);            // it is restarted on the same port
    await m.runCycle();
    const back = ep(m.getStatus(), mine.port, "/health");
    expect(back.health).toBe("up");
    expect(back.uptimePercent).toBe(66.7);                              // up, down, up
    expect(back.checks).toBe(3);
    expect(back.spark).toEqual([expect.any(Number), null, expect.any(Number)]);
    await again.close();
  });

  it("'since' moves only when the state really changes", async () => {
    let t = 1_000_000;
    const mine = await listenHttp(handlers.api);
    const m = new Monitor(testConfig({ scanPorts: [mine.port] }), 4100, { now: () => t });
    await m.runCycle(); const first = ep(m.getStatus(), mine.port, "/health").since;
    t += 30_000; await m.runCycle();
    expect(ep(m.getStatus(), mine.port, "/health").since).toBe(first);   // still up: unchanged
    await mine.close(); t += 30_000; await m.runCycle();
    expect(ep(m.getStatus(), mine.port, "/health").since).toBe(t);       // went down now
  });

  it("a service that is gone for FORGET_AFTER is removed from the list", async () => {
    let t = 5_000_000;
    const mine = await listenHttp(handlers.api);
    const m = new Monitor(testConfig({ scanPorts: [mine.port], forgetAfterMs: 120_000 }), 4100, { now: () => t });
    await m.runCycle(); await mine.close();
    t += 30_000; await m.runCycle(); expect(m.getStatus().services).toHaveLength(1);   // still shown as DOWN
    t += 60_000; await m.runCycle(); expect(m.getStatus().services).toHaveLength(1);
    t += 60_000; await m.runCycle(); expect(m.getStatus().services).toHaveLength(0);   // forgotten
  });
});

describe("Monitor: services that start later", () => {
  it("picks up a newly started API on the next cycle with no configuration", async () => {
    const lateAt = await freePort();
    const m = new Monitor(testConfig({ scanPorts: [api.port, lateAt] }), 4100);
    await m.runCycle();
    expect(m.getStatus().services).toHaveLength(1);
    const late = await listenHttp(handlers.api, lateAt);
    await m.runCycle();
    expect(m.getStatus().services.map(s => s.port)).toEqual([api.port, lateAt].sort((a, b) => a - b));
    await late.close();
  });
});

describe("Monitor: bookkeeping", () => {
  it("keeps only HISTORY_SIZE samples per endpoint", async () => {
    const m = new Monitor(testConfig({ scanPorts: [api.port], historySize: 4 }), 4100);
    for (let i = 0; i < 9; i++) await m.runCycle();
    expect(ep(m.getStatus(), api.port, "/health").checks).toBe(4);
  });
  it("overlapping cycles are ignored", async () => {
    const scan = vi.fn(async (...a: Parameters<typeof scanLoopback>) => { await sleep(80); return scanLoopback(...a); });
    const m = new Monitor(testConfig({ scanPorts: [api.port] }), 4100, { scan });
    await Promise.all([m.runCycle(), m.runCycle(), m.runCycle()]);
    expect(scan).toHaveBeenCalledTimes(1);
  });
  it("reports scanning state, and nextScanAt = last start + interval", async () => {
    const m = new Monitor(testConfig({ scanPorts: [api.port], intervalMs: 30_000 }), 4100);
    expect(m.getStatus()).toMatchObject({ scanning: false, nextScanAt: null, lastScan: null });
    const p = m.runCycle();
    expect(m.getStatus().scanning).toBe(true);
    await p;
    const st = m.getStatus();
    expect(st.scanning).toBe(false);
    expect(st.nextScanAt).toBe(st.lastScan!.startedAt + 30_000);
  });
  it("shows nothing for a service whose first health check has not run yet", async () => {
    const m = new Monitor(testConfig({ scanPorts: [api.port] }), 4100);
    expect(m.getStatus().services).toEqual([]);
  });
});

describe("Monitor: 'Scan now'", () => {
  it("refuses while a scan is running or one just started, accepts after that", async () => {
    let t = 10_000_000;
    const scan = vi.fn(async (...a: Parameters<typeof scanLoopback>) => { await sleep(60); return scanLoopback(...a); });
    const m = new Monitor(testConfig({ scanPorts: [api.port] }), 4100, { scan, now: () => t });
    const running = m.runCycle();
    expect(m.triggerScan()).toEqual({ started: false, reason: "a scan is already running" });
    await running;
    expect(m.triggerScan().started).toBe(false);                 // too soon (same instant)
    t += 3500;
    expect(m.triggerScan().started).toBe(true);
  });
  it("wakes the background loop early", async () => {
    let t = 20_000_000;
    const scan = vi.fn(async (...a: Parameters<typeof scanLoopback>) => scanLoopback(...a));
    const m = new Monitor(testConfig({ scanPorts: [api.port], intervalMs: 600_000 }), 4100, { scan, now: () => t });
    m.start();
    await vi.waitFor(() => expect(m.getStatus().lastScan).not.toBeNull());   // first cycle fully finished
    expect(scan).toHaveBeenCalledTimes(1);
    t += 10_000;
    expect(m.triggerScan().started).toBe(true);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2), { timeout: 2000 });
    m.stop();
  });
  it("the loop keeps cycling on its own interval and stops when asked", async () => {
    const scan = vi.fn(async (...a: Parameters<typeof scanLoopback>) => scanLoopback(...a));
    const m = new Monitor(testConfig({ scanPorts: [api.port], intervalMs: 120 }), 4100, { scan });
    m.start();
    await vi.waitFor(() => expect(scan.mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    m.stop(); await sleep(150);
    const n = scan.mock.calls.length; await sleep(300);
    expect(scan.mock.calls.length).toBe(n);
  });
});
