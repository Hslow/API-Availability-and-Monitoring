/** One read-only HTTP GET against a loopback address. Never sends credentials or a body. */
import http from "node:http";
import { performance } from "node:perf_hooks";
import type { LoopbackHost } from "./config.js";

export type ProbeFailure = "refused" | "timeout" | "reset" | "not-http" | "error";

export interface ProbeResult {
  responded: boolean;            // a valid HTTP response arrived
  statusCode: number | null;
  ms: number;                    // time until the response headers arrived
  failure?: ProbeFailure;
  contentType?: string;
  server?: string;
  body?: string;                 // first ~2 KB, only when readBody was requested
}

export interface ProbeOptions {
  host: LoopbackHost;
  port: number;
  path: string;
  timeoutMs: number;
  readBody?: boolean;
}

const BODY_LIMIT = 2048;

/** A response may carry a header twice (Node then gives an array) or an absurdly long one; it is shown on screen. */
const headerText = (v: string | string[] | undefined): string | undefined => {
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined ? undefined : first.slice(0, 100);
};

export function httpProbe(opts: ProbeOptions): Promise<ProbeResult> {
  return new Promise(resolve => {
    const started = performance.now();
    let settled = false;
    const done = (r: Omit<ProbeResult, "ms"> & { ms?: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve({ ms: Math.round(performance.now() - started), ...r });
    };

    const req = http.request(
      {
        host: opts.host, port: opts.port, path: opts.path, method: "GET", agent: false,
        headers: { Host: `localhost:${opts.port}`, "User-Agent": "local-api-monitor/1.0", Accept: "*/*", Connection: "close" },
      },
      res => {
        const ms = Math.round(performance.now() - started);
        const base = {
          responded: true, statusCode: res.statusCode ?? null, ms,
          contentType: headerText(res.headers["content-type"]), server: headerText(res.headers.server),
        };
        res.on("error", () => { /* ignore errors after we have what we need */ });
        if (!opts.readBody) { done(base); res.destroy(); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => done({ ...base, body: Buffer.concat(chunks).toString("utf8", 0, BODY_LIMIT) });
        res.on("data", (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size >= BODY_LIMIT) { finish(); res.destroy(); }
        });
        res.on("end", finish);
        res.on("close", finish);
      },
    );

    // One overall deadline, so a server that trickles bytes forever cannot hang a cycle.
    const deadline = setTimeout(() => {
      done({ responded: false, statusCode: null, failure: "timeout" });
      req.destroy();
    }, opts.timeoutMs);

    req.on("error", (err: NodeJS.ErrnoException) => {
      const code = err.code ?? "";
      const failure: ProbeFailure =
        code === "ECONNREFUSED" ? "refused"
        : code === "ECONNRESET" || code === "EPIPE" ? "reset"
        : code.startsWith("HPE_") ? "not-http"
        : "error";
      done({ responded: false, statusCode: null, failure });
    });
    req.end();
  });
}
