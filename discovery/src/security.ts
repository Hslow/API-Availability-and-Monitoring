/**
 * The monitor's web page lists what runs on your computer, so only YOU (your browser, talking to
 * localhost) may use it:
 *  - it listens on 127.0.0.1 only (see index.ts),
 *  - requests whose Host header is not localhost:<port> are refused. That blocks "DNS rebinding",
 *    where a hostile website points its own name at 127.0.0.1 to read local services,
 *  - state-changing requests (POST) must not come from a non-local website (Origin check).
 */
import type { NextFunction, Request, Response } from "express";

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseHostHeader(value: string | undefined): { hostname: string; port: string } | null {
  if (!value) return null;
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value.trim().toLowerCase());
  return m ? { hostname: m[1], port: m[2] ?? "" } : null;
}

export function hostGuard(port: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const host = parseHostHeader(req.headers.host);
    if (!host || !LOOPBACK_NAMES.has(host.hostname) || host.port !== String(port)) {
      res.status(403).json({ error: true, message: "This monitor only answers requests addressed to localhost." });
      return;
    }
    next();
  };
}

export function originGuard(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let hostname = "";
    try { hostname = new URL(origin).hostname; } catch { /* malformed -> rejected below */ }
    if (!LOOPBACK_NAMES.has(hostname.startsWith("[") ? hostname : hostname === "::1" ? "[::1]" : hostname)) {
      res.status(403).json({ error: true, message: "Requests from other websites are not allowed." });
      return;
    }
  }
  next();
}
