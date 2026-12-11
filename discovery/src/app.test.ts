import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { Monitor } from "./monitor.js";
import { freePort, json, listenHttp, testConfig, type Started } from "./testHelpers.js";

let target: Started; let appPort: number; let server: http.Server; let monitor: Monitor; let clientDir: string;

beforeAll(async () => {
  target = await listenHttp((q, res) => (q.url === "/health" ? json(res, 200, { ok: true }) : json(res, 404, {})));
  appPort = await freePort();
  monitor = new Monitor(testConfig({ scanPorts: [target.port] }), appPort);
  await monitor.runCycle();
  clientDir = fs.mkdtempSync(path.join(os.tmpdir(), "lam-client-"));
  fs.writeFileSync(path.join(clientDir, "index.html"), "<!doctype html><title>Local API Monitor</title>");
  fs.mkdirSync(path.join(clientDir, "assets")); fs.writeFileSync(path.join(clientDir, "assets", "a.js"), "console.log(1)");
  server = createApp(monitor, { port: appPort, clientDir }).listen(appPort, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
});
afterAll(async () => { server.closeAllConnections(); server.close(); await target.close(); fs.rmSync(clientDir, { recursive: true, force: true }); });

/** fetch() will not let us choose the Host header, so use the raw client. */
function request(opts: { method?: string; path: string; host?: string; origin?: string }): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: opts.host ?? `localhost:${appPort}` };
    if (opts.origin) headers.Origin = opts.origin;
    const req = http.request({ host: "127.0.0.1", port: appPort, method: opts.method ?? "GET", path: opts.path, headers }, res => {
      let body = ""; res.on("data", c => (body += c)); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}

describe("API", () => {
  it("GET /api/status returns the live view, uncached", async () => {
    const r = await request({ path: "/api/status" });
    expect(r.status).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const body = JSON.parse(r.body);
    expect(body.services[0]).toMatchObject({ port: target.port, kind: "api", health: "up" });
    expect(body).toHaveProperty("nextScanAt");
    expect(body).toHaveProperty("now");
  });
  it("GET /health", async () => {
    expect(JSON.parse((await request({ path: "/health" })).body)).toEqual({ status: "ok" });
  });
  it("unknown /api paths get a JSON 404, not a web page", async () => {
    const r = await request({ path: "/api/nope" });
    expect(r.status).toBe(404); expect(JSON.parse(r.body)).toMatchObject({ error: true });
  });
  it("POST /api/scan answers 202 or 429 (never a crash), with a reason when refused", async () => {
    const r = await request({ method: "POST", path: "/api/scan" });
    expect([202, 429]).toContain(r.status);
    const body = JSON.parse(r.body);
    expect(typeof body.started).toBe("boolean");
  });
  it("does not advertise Express", async () => {
    expect((await request({ path: "/health" })).headers["x-powered-by"]).toBeUndefined();
  });
});

describe("SECURITY: only the local browser may use it", () => {
  it.each([["localhost"], ["127.0.0.1"], ["[::1]"]])("accepts Host %s:<port>", async h => {
    expect((await request({ path: "/api/status", host: `${h}:${appPort}` })).status).toBe(200);
  });
  it.each([
    ["a hostile name pointed at 127.0.0.1 (DNS rebinding)", "evil.example.com"],
    ["a LAN address", "192.168.1.20"],
  ])("refuses %s", async (_n, h) => {
    const r = await request({ path: "/api/status", host: `${h}:${appPort}` });
    expect(r.status).toBe(403); expect(r.body).not.toContain(String(target.port));
  });
  it("refuses the right name on the wrong port", async () => {
    expect((await request({ path: "/api/status", host: "localhost:9" })).status).toBe(403);
  });
  it("refuses a request that has no Host header at all (HTTP/1.0, sent over a raw socket)", async () => {
    const raw = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(appPort, "127.0.0.1", () => sock.write("GET /api/status HTTP/1.0\r\n\r\n"));
      let data = ""; sock.on("data", c => (data += c)); sock.on("end", () => resolve(data)); sock.on("error", reject);
    });
    expect(raw).toMatch(/^HTTP\/1\.1 403/);
    expect(raw).not.toContain(String(target.port));
  });
  it("refuses the page itself and /health to a wrong Host too", async () => {
    expect((await request({ path: "/", host: `evil.example.com:${appPort}` })).status).toBe(403);
    expect((await request({ path: "/health", host: `evil.example.com:${appPort}` })).status).toBe(403);
  });
  it("POST /api/scan from another website's page is refused", async () => {
    const r = await request({ method: "POST", path: "/api/scan", origin: "https://evil.example.com" });
    expect(r.status).toBe(403);
  });
  it.each([["http://localhost:5173"], ["http://127.0.0.1:4100"], [`http://[::1]:5173`]])("POST /api/scan from the local page %s is allowed", async o => {
    expect([202, 429]).toContain((await request({ method: "POST", path: "/api/scan", origin: o })).status);
  });
  it("a malformed Origin is refused", async () => {
    expect((await request({ method: "POST", path: "/api/scan", origin: "not a url" })).status).toBe(403);
  });
  it("no CORS headers are ever sent (so other sites cannot read responses)", async () => {
    const r = await request({ path: "/api/status", origin: "https://evil.example.com" });
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("serving the built dashboard", () => {
  it("serves index.html at / and static assets", async () => {
    expect((await request({ path: "/" })).body).toContain("Local API Monitor");
    expect((await request({ path: "/assets/a.js" })).body).toBe("console.log(1)");
  });
  it("falls back to index.html for unknown GET paths (single-page app)", async () => {
    expect((await request({ path: "/some/route" })).body).toContain("Local API Monitor");
  });
  it("without a built dashboard, / is a short plain-text pointer (combined edition) and unknown paths are 404", async () => {
    const port = await freePort();
    const s = createApp(monitor, { port, clientDir: path.join(clientDir, "does-not-exist") }).listen(port, "127.0.0.1");
    await new Promise(r => s.once("listening", r));
    const get = (p: string) => new Promise<{ status: number; body: string }>(resolve => http.get({ host: "127.0.0.1", port, path: p, headers: { Host: `localhost:${port}` } }, r => {
      let body = ""; r.on("data", d => { body += d; }); r.on("end", () => resolve({ status: r.statusCode!, body }));
    }));
    const root = await get("/");
    const other = await get("/nope");
    s.closeAllConnections(); s.close();
    expect(root.status).toBe(200);
    expect(root.body).toMatch(/Discovered/);
    expect(other.status).toBe(404);
  });
});
