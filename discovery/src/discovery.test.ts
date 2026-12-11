import { afterAll, describe, expect, it } from "vitest";
import { identifyService } from "./discovery.js";
import { json, listenHttp, listenRawTcp, type Started } from "./testHelpers.js";

const cleanup: Started[] = [];
afterAll(async () => { for (const s of cleanup) await s.close(); });
const cfg = { probeTimeoutMs: 800 };
const identify = (port: number) => identifyService("127.0.0.1", port, cfg);
const paths = (i: Awaited<ReturnType<typeof identify>>) => i!.endpoints.map(e => e.path);

const html = "<!doctype html><html><body>app shell</body></html>";

describe("identifyService", () => {
  it("a JSON REST API with no root route: kind api, finds its health endpoints, keeps '/' as an alive-check", async () => {
    const s = await listenHttp((q, res) => {
      if (q.url === "/health" || q.url === "/api/health") return json(res, 200, { status: "ok" });
      res.writeHead(404, { "Content-Type": "text/html" }); res.end("Cannot GET " + q.url);
    }); cleanup.push(s);
    const info = await identify(s.port);
    expect(info!.kind).toBe("api");
    expect(info!.endpoints).toEqual([
      { path: "/", mode: "alive" }, { path: "/health", mode: "strict" }, { path: "/api/health", mode: "strict" },
    ]);
  });

  it("a single-page-app dev server that answers 200 + index.html to EVERY path: kind web, no fake endpoints", async () => {
    const s = await listenHttp((_q, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(html); }); cleanup.push(s);
    const info = await identify(s.port);
    expect(info!.kind).toBe("web");
    expect(paths(info)).toEqual(["/"]);            // without the baseline check this would list ~14 paths
  });

  it("a SPA that ALSO serves a real JSON /api/health: keeps only that one", async () => {
    const s = await listenHttp((q, res) => {
      if (q.url === "/api/health") return json(res, 200, { ok: true });
      res.writeHead(200, { "Content-Type": "text/html" }); res.end(html);
    }); cleanup.push(s);
    const info = await identify(s.port);
    expect(paths(info)).toEqual(["/", "/api/health"]);
    expect(info!.kind).toBe("api");
  });

  it("a service behind a login wall (401 for every path) does not produce a pile of fake endpoints", async () => {
    const s = await listenHttp((_q, res) => json(res, 401, { error: "login required" })); cleanup.push(s);
    const info = await identify(s.port);
    expect(paths(info)).toEqual(["/"]);
  });

  it("an API where only some paths are protected: a 401 on a REAL path still counts", async () => {
    const s = await listenHttp((q, res) => {
      if (q.url === "/api/status") return json(res, 401, { error: "login required" });
      json(res, 404, { error: "no such route" });
    }); cleanup.push(s);
    expect(paths(await identify(s.port))).toEqual(["/", "/api/status"]);
  });

  it("REGRESSION: an API that starts up already broken (/health = 500) still gets /health registered, so the failure is reported", async () => {
    const s = await listenHttp((q, res) => q.url === "/health" ? json(res, 500, { status: "broken" }) : json(res, 404, {})); cleanup.push(s);
    expect(paths(await identify(s.port))).toEqual(["/", "/health"]);
  });

  it("but a server that returns 500 for EVERY path does not produce a pile of fake endpoints", async () => {
    const s = await listenHttp((_q, res) => json(res, 500, {})); cleanup.push(s);
    expect(paths(await identify(s.port))).toEqual(["/"]);
  });

  it("an HTML site with 404s elsewhere is kind web", async () => {
    const s = await listenHttp((q, res) => {
      if (q.url === "/") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end(html); }
      res.writeHead(404, { "Content-Type": "text/html" }); res.end("nope");
    }); cleanup.push(s);
    expect((await identify(s.port))!.kind).toBe("web");
  });

  it("a server that errors on everything is still recognised as HTTP", async () => {
    const s = await listenHttp((_q, res) => { res.writeHead(500); res.end("boom"); }); cleanup.push(s);
    const info = await identify(s.port);
    expect(info!.kind).toBe("http"); expect(paths(info)).toEqual(["/"]);
  });

  it("an open port that is not HTTP (database, SSH, ...) is ignored", async () => {
    const s = await listenRawTcp("SSH-2.0-OpenSSH_9.6\r\n"); cleanup.push(s);
    expect(await identify(s.port)).toBeNull();
  });

  it("only conventional read-only GET paths are ever requested", async () => {
    const seen = new Set<string>(); const methods = new Set<string>();
    const s = await listenHttp((q, res) => { seen.add(q.url!); methods.add(q.method!); json(res, 404, {}); }); cleanup.push(s);
    await identify(s.port);
    expect([...methods]).toEqual(["GET"]);
    for (const u of seen) expect(u === "/" || u.startsWith("/__lam_probe_") || /^\/(health|healthz|ready|ping|status|api|v1|actuator\/health|_health)/.test(u)).toBe(true);
    expect(seen.size).toBeLessThanOrEqual(16);
  });
});
