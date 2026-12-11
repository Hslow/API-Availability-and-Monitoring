/** Turns one probe result into a health state a person can act on. */
import type { EndpointMode } from "./discovery.js";
import type { ProbeFailure, ProbeResult } from "./probe.js";

/**
 * up    - answered correctly and quickly
 * slow  - answered correctly but slower than SLOW_MS
 * error - the program IS running and answered, but with a failure (HTTP 5xx, missing endpoint...)
 * down  - nothing answered (connection refused, timed out, reset, no longer speaks HTTP)
 */
export type Health = "up" | "slow" | "error" | "down";

export const HEALTH_RANK: Record<Health, number> = { up: 0, slow: 1, error: 2, down: 3 };

const FAILURE_TEXT: Record<ProbeFailure, string> = {
  refused: "connection refused (nothing is listening)",
  timeout: "no answer before the timeout",
  reset: "connection was reset",
  "not-http": "stopped answering in HTTP",
  error: "connection error",
};

export function classify(
  mode: EndpointMode, r: ProbeResult, slowMs: number,
): { health: Health; note?: string } {
  if (!r.responded || r.statusCode === null) {
    return { health: "down", note: FAILURE_TEXT[r.failure ?? "error"] };
  }
  const code = r.statusCode;
  let health: Health;
  let note: string | undefined;
  if (mode === "alive") {
    health = code < 500 ? "up" : "error";
    if (health === "error") note = `HTTP ${code}`;
    else if (code === 401 || code === 403) note = "answers, but needs a login";
  } else if ((code >= 200 && code < 400)) {
    health = "up";
  } else if (code === 401 || code === 403) {
    health = "up";
    note = "answers, but needs a login";
  } else {
    health = "error";
    note = code === 404 ? "endpoint no longer exists (HTTP 404)" : `HTTP ${code}`;
  }
  if (health === "up" && r.ms > slowMs) {
    health = "slow";
    note = `${r.ms} ms is slower than the ${slowMs} ms limit`;
  }
  return { health, note };
}

export const isAvailable = (h: Health) => h === "up" || h === "slow";
