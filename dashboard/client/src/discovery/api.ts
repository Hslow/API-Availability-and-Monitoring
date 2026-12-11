/**
 * Talks to the local-discovery service THROUGH the backend (/discovery/*), so the browser still
 * only ever calls one origin. `fetchStatus` resolves to `null` when discovery is not switched on
 * (the backend answers 404), which lets the dashboard hide the tab instead of showing an error.
 */
import type { StatusView } from "./types";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export function isStatusView(v: unknown): v is StatusView {
  return isObj(v) && typeof v.now === "number" && typeof v.intervalSeconds === "number" &&
    typeof v.scanning === "boolean" && Array.isArray(v.services) && isObj(v.summary) &&
    (v.services as unknown[]).every(s => isObj(s) && typeof s.port === "number" && Array.isArray(s.endpoints));
}

export async function fetchDiscovery(signal?: AbortSignal): Promise<StatusView | null> {
  const res = await fetch("/discovery/status", { signal, cache: "no-store" });
  if (res.status === 404) return null;
  if (res.status === 502) throw new Error("The local-discovery service is not running (start it with npm start)");
  if (!res.ok) throw new Error(`Discovery answered HTTP ${res.status}`);
  const data: unknown = await res.json();
  if (!isStatusView(data)) throw new Error("Discovery sent a response this page does not understand");
  return data;
}

export async function requestScan(): Promise<{ started: boolean; reason?: string }> {
  const res = await fetch("/discovery/scan", { method: "POST" });
  if (res.status !== 202 && res.status !== 429) throw new Error(`Discovery answered HTTP ${res.status}`);
  return (await res.json()) as { started: boolean; reason?: string };
}

/** Backend rule (endpoint.validation.js): intervals are 30 s .. 24 h. */
export const MIN_INTERVAL_S = 30;

/**
 * Promote a discovered endpoint to a permanent, stored one: POST /api/endpoints.
 * The loopback address is used literally (never the word "localhost"), so the backend's
 * SSRF guard sees a plain 127.0.0.1 / ::1 target and no DNS lookup can redirect it.
 */
export async function registerEndpoint(url: string, intervalSeconds: number): Promise<{ id: number | null; duplicate: boolean }> {
  const res = await fetch("/api/endpoints", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, http_method: "GET", check_interval: Math.max(MIN_INTERVAL_S, Math.round(intervalSeconds)) }),
  });
  let body: Record<string, unknown> = {};
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* not JSON */ }
  if (res.status === 409) return { id: null, duplicate: true };   // already registered: same end result
  if (!res.ok) {
    const details = Array.isArray(body.details) ? ` (${body.details.join("; ")})` : "";
    const msg = (typeof body.message === "string" ? body.message : `HTTP ${res.status}`) + details;
    throw new Error(
      res.status === 400 && /private|reserved/i.test(msg)
        ? `${msg}. Start the backend with ALLOW_LOOPBACK_TARGETS=true (npm start does this for you).`
        : msg,
    );
  }
  const id = typeof body.endpoint_id === "number" ? body.endpoint_id : typeof body.id === "number" ? body.id : null;
  return { id, duplicate: false };
}
