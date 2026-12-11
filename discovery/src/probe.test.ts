import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { httpProbe } from "./probe.js";
import { freePort, json, listenHttp, listenRawTcp, sleep, type Started } from "./testHelpers.js";

const cleanup: Started[] = [];
afterAll(async () => { for (const s of cleanup) await s.close(); });
const probe = (port: number, path = "/", extra: object = {}) =>
  httpProbe({ host: "127.0.0.1", port, path, timeoutMs: 600, ...extra });

describe("httpProbe", () => {
  it("returns status, timing, content type and the server header", async () => {
    const s = await listenHttp((_q, res) => { res.setHeader("Server", "demo/1.0"); json(res, 200, { ok: true }); }); cleanup.push(s);
    const r = await probe(s.port, "/health", { readBody: true });
    expect(r).toMatchObject({ responded: true, statusCode: 200, contentType: "application/json", server: "demo/1.0" });
    expect(r.body).toBe('{"ok":true}');
  });
  it("passes the requested path and a localhost Host header", async () => {
    let seen = { url: "", host: "", agent: "" };
    const s = await listenHttp((q, res) => { seen = { url: q.url!, host: q.headers.host!, agent: q.headers["user-agent"]! }; res.end("x"); }); cleanup.push(s);
    await probe(s.port, "/api/health");
    expect(seen).toEqual({ url: "/api/health", host: `localhost:${s.port}`, agent: "local-api-monitor/1.0" });
  });
  it("reports non-2xx statuses as ordinary responses", async () => {
    const s = await listenHttp((_q, res) => json(res, 503, {})); cleanup.push(s);
    expect(await probe(s.port)).toMatchObject({ responded: true, statusCode: 503 });
  });
  it("measures time until the headers arrive", async () => {
    const s = await listenHttp(async (_q, res) => { await sleep(250); res.end("late"); }); cleanup.push(s);
    expect((await probe(s.port)).ms).toBeGreaterThanOrEqual(230);
  });
  it("does not wait for a slow body when only the status is needed", async () => {
    const s = await listenHttp((_q, res) => { res.writeHead(200); res.write("start"); /* never ends */ }); cleanup.push(s);
    const t = Date.now(); const r = await probe(s.port);
    expect(r.responded).toBe(true); expect(Date.now() - t).toBeLessThan(400);
  });
  it("reads at most ~2 KB of body", async () => {
    const s = await listenHttp((_q, res) => res.end("a".repeat(100_000))); cleanup.push(s);
    const r = await probe(s.port, "/", { readBody: true });
    expect(r.body!.length).toBeLessThanOrEqual(2048);
  });
  it("connection refused", async () => {
    expect(await probe(await freePort())).toMatchObject({ responded: false, failure: "refused", statusCode: null });
  });
  it("timeout: accepts the connection but never answers", async () => {
    const sockets: net.Socket[] = [];
    const server = net.createServer(s => { sockets.push(s); });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const r = await httpProbe({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/", timeoutMs: 300 });
    expect(r).toMatchObject({ responded: false, failure: "timeout" });
    expect(r.ms).toBeGreaterThanOrEqual(280); expect(r.ms).toBeLessThan(900);
    sockets.forEach(s => s.destroy()); server.close();
  });
  it("reset: the service drops the connection immediately", async () => {
    const server = net.createServer(s => s.destroy());
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const r = await probe((server.address() as AddressInfo).port);
    expect(r.responded).toBe(false); expect(["reset", "error"]).toContain(r.failure);
    server.close();
  });
  it("not-http: a service that answers in some other protocol", async () => {
    const s = await listenRawTcp("SSH-2.0-OpenSSH_9.6\r\n"); cleanup.push(s);
    expect(await probe(s.port)).toMatchObject({ responded: false, failure: "not-http" });
  });
  it("two Server headers (an array in Node) do not break it; absurdly long ones are cut", async () => {
    const s = await listenHttp((_q, res) => { res.setHeader("Server", ["first", "second"]); res.end("x"); }); cleanup.push(s);
    expect((await probe(s.port)).server).toBe("first");
    const t = await listenHttp((_q, res) => { res.setHeader("Server", "x".repeat(5000)); res.end("x"); }); cleanup.push(t);
    expect((await probe(t.port)).server!.length).toBe(100);
  });
});
