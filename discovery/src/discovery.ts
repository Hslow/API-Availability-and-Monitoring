// service discovery
import type { LoopbackHost } from "./config.js";
import { httpProbe, type ProbeResult } from "./probe.js";

export const CANDIDATE_PATHS = [
  "/health", "/healthz", "/health/live", "/health/ready", "/ready", "/ping", "/status",
  "/api", "/api/health", "/api/status", "/api/v1", "/v1", "/actuator/health", "/_health",
] as const;

export type ServiceKind = "api" | "web" | "http";

// endpoint check mode
export type EndpointMode = "alive" | "strict";

export interface EndpointSpec { path: string; mode: EndpointMode }
export interface ServiceInfo { kind: ServiceKind; server?: string; endpoints: EndpointSpec[] }

type ProbeFn = typeof httpProbe;

const mime = (ct?: string) => (ct ?? "").split(";")[0].trim().toLowerCase();
const isJson = (ct?: string) => mime(ct).includes("json");
const isHtml = (ct?: string) => mime(ct) === "text/html";
const is2xx = (r: ProbeResult) => r.statusCode !== null && r.statusCode >= 200 && r.statusCode < 300;

// catch-all page check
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
  if (!root.responded) return null;

  const randomPath = `/__lam_probe_${Math.random().toString(36).slice(2, 10)}`;
  const baseline = await get(randomPath);
  const catchAll = baseline.responded && is2xx(baseline);
  // login wall
  const loginWall = baseline.responded && (baseline.statusCode === 401 || baseline.statusCode === 403);

  // failing paths
  const failsEverywhere = baseline.responded && baseline.statusCode !== null && baseline.statusCode >= 500;

  const found: EndpointSpec[] = [];
  let jsonSeen = false;
  for (const path of CANDIDATE_PATHS) {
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
