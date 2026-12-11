/**
 * Works out WHAT is listening on an open port, and which of its endpoints are worth watching.
 *
 *  1. GET /            -> not HTTP at all?  Then it is ignored (a database, SSH, a raw TCP service...).
 *  2. GET <random>     -> a "baseline" for a path that cannot exist. Single-page apps (Vite, React,
 *                         Angular dev servers) answer 200 + index.html to EVERY path, which would
 *                         make every probe look like a real endpoint. We compare against this.
 *  3. GET <well-known health paths> (/health, /api/health, /ping ...) -> keep the ones that exist
 *                         (including ones that exist but are failing right now).
 *
 * Only a short fixed list of conventional, read-only paths is ever requested.
 */
import type { LoopbackHost } from "./config.js";
import { httpProbe, type ProbeResult } from "./probe.js";

export const CANDIDATE_PATHS = [
  "/health", "/healthz", "/health/live", "/health/ready", "/ready", "/ping", "/status",
  "/api", "/api/health", "/api/status", "/api/v1", "/v1", "/actuator/health", "/_health",
] as const;

export type ServiceKind = "api" | "web" | "http";

/** alive  = any non-5xx HTTP answer means the service is up (used for "/", which many APIs don't define)
 *  strict = must answer 2xx/3xx (or 401/403 = "exists but needs a login") */
export type EndpointMode = "alive" | "strict";

export interface EndpointSpec { path: string; mode: EndpointMode }
export interface ServiceInfo { kind: ServiceKind; server?: string; endpoints: EndpointSpec[] }

type ProbeFn = typeof httpProbe;

const mime = (ct?: string) => (ct ?? "").split(";")[0].trim().toLowerCase();
const isJson = (ct?: string) => mime(ct).includes("json");
const isHtml = (ct?: string) => mime(ct) === "text/html";
const is2xx = (r: ProbeResult) => r.statusCode !== null && r.statusCode >= 200 && r.statusCode < 300;

/** Same content type and same opening bytes => it is the catch-all page again, not a real endpoint. */
function sameAsBaseline(r: ProbeResult, baseline: ProbeResult): boolean {
  return mime(r.contentType) === mime(baseline.contentType) &&
    (r.body ?? "").slice(0, 200) === (baseline.body ?? "").slice(0, 200);
}

export async function identifyService(
  host: LoopbackHost,
  port: number,
  cfg: { probeTimeoutMs: number },
  probe: ProbeFn = httpProbe,
): Promise<ServiceInfo | null> {
  const get = (path: string) => probe({ host, port, path, timeoutMs: cfg.probeTimeoutMs, readBody: true });

  const root = await get("/");
  if (!root.responded) return null;                       // open port, but it does not speak HTTP

  const randomPath = `/__lam_probe_${Math.random().toString(36).slice(2, 10)}`;
  const baseline = await get(randomPath);
  const catchAll = baseline.responded && is2xx(baseline);
  // A service that answers 401/403 to a path that cannot exist is behind a login wall: its 401s say
  // nothing about which endpoints are real, so they must not be counted as discoveries.
  const loginWall = baseline.responded && (baseline.statusCode === 401 || baseline.statusCode === 403);

  // A path that fails (5xx) while a path that cannot exist does NOT is a real endpoint that is
  // broken right now - exactly what a monitor must report, not silently skip. If the server
  // answers 5xx to everything, a 5xx says nothing about which paths are real.
  const failsEverywhere = baseline.responded && baseline.statusCode !== null && baseline.statusCode >= 500;

  const found: EndpointSpec[] = [];
  let jsonSeen = false;
  for (const path of CANDIDATE_PATHS) {                    // one at a time: gentle on the service
    const r = await get(path);
    if (!r.responded || r.statusCode === null) continue;
    const exists =
      is2xx(r) ||
      (!loginWall && (r.statusCode === 401 || r.statusCode === 403)) ||
      (!failsEverywhere && r.statusCode >= 500);
    if (!exists) continue;
    if (catchAll && sameAsBaseline(r, baseline)) continue;
    found.push({ path, mode: "strict" });
    if (isJson(r.contentType)) jsonSeen = true;
  }

  const kind: ServiceKind =
    jsonSeen || isJson(root.contentType) ? "api"
    : is2xx(root) && isHtml(root.contentType) ? "web"
    : "http";

  return { kind, server: root.server, endpoints: [{ path: "/", mode: "alive" }, ...found] };
}
