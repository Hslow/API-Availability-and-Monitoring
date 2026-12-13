import type { ServiceView, EndpointView } from "./types";

// monitor URL
export function monitorUrl(service: ServiceView, endpoint: EndpointView): string {
  const host = service.host === "::1" ? "[::1]" : "127.0.0.1";
  const path = endpoint.path.startsWith("/") ? endpoint.path : `/${endpoint.path}`;
  return `http://${host}:${service.port}${path}`;
}

// endpoint key
export function localKey(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:") return null;
    const h = u.hostname;
    if (!(h === "localhost" || h === "[::1]" || /^127\./.test(h))) return null;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.port || "80"}${path}${u.search}`;
  } catch {
    return null;
  }
}

export function monitoredKeys(registeredUrls: string[]): Set<string> {
  const s = new Set<string>();
  for (const u of registeredUrls) { const k = localKey(u); if (k) s.add(k); }
  return s;
}
