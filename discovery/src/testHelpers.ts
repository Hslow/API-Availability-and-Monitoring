import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import type { Config } from "./config.js";

export interface Started { port: number; close: () => Promise<void>; server: http.Server | net.Server }

export function listenHttp(handler: http.RequestListener, port = 0, host = "127.0.0.1"): Promise<Started> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once("error", reject);
    server.listen(port, host, () => resolve({
      port: (server.address() as AddressInfo).port, server,
      close: () => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }),
    }));
  });
}

/** A plain TCP service that is NOT HTTP (like a database or SSH). */
export function listenRawTcp(reply = "HELLO\r\n"): Promise<Started> {
  return new Promise(resolve => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer(sock => {
      sockets.add(sock); sock.on("close", () => sockets.delete(sock)); sock.on("error", () => {});
      sock.write(reply);
    });
    server.listen(0, "127.0.0.1", () => resolve({
      port: (server.address() as AddressInfo).port, server,
      close: () => new Promise<void>(r => { sockets.forEach(s => s.destroy()); server.close(() => r()); }),
    }));
  });
}

export async function freePort(): Promise<number> {
  const s = await listenHttp(() => {});
  const p = s.port;
  await s.close();
  return p;
}

export const json = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    port: 4100, intervalMs: 30_000, scanPorts: [], connectTimeoutMs: 300, probeTimeoutMs: 800, slowMs: 300,
    historySize: 50, forgetAfterMs: 60_000, rediscoverMs: 600_000, nonHttpRetryMs: 300_000,
    maxScanConcurrency: 50, maxProbeConcurrency: 8, ...over,
  };
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
