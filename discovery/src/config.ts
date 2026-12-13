// discovery settings
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const;
export type LoopbackHost = (typeof LOOPBACK_HOSTS)[number];

// default scan ports
export const DEFAULT_SCAN_PORTS = "80,81,443,1337,3000-9999";
const MAX_SCAN_PORTS = 30_000;

export interface Config {
  port: number;
  intervalMs: number;
  scanPorts: number[];
  connectTimeoutMs: number;  // TCP connect attempt
  probeTimeoutMs: number;
  slowMs: number;
  historySize: number;
  forgetAfterMs: number;
  rediscoverMs: number;
  nonHttpRetryMs: number;
  maxScanConcurrency: number;
  maxProbeConcurrency: number;
}

// parse port list
export function parsePortSpec(spec: string): number[] {
  const ports = new Set<number>();
  for (const raw of spec.split(",")) {
    const part = raw.trim();
    if (part === "") continue;
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (!m) throw new Error(`SCAN_PORTS: "${part}" is not a port or a range like 3000-3999`);
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (from < 1 || to > 65535) throw new Error(`SCAN_PORTS: ports must be between 1 and 65535 (got "${part}")`);
    if (from > to) throw new Error(`SCAN_PORTS: range "${part}" starts after it ends`);
    for (let p = from; p <= to; p++) {
      ports.add(p);
      if (ports.size > MAX_SCAN_PORTS) throw new Error(`SCAN_PORTS: more than ${MAX_SCAN_PORTS} ports; narrow the list`);
    }
  }
  if (ports.size === 0) throw new Error("SCAN_PORTS: no ports given");
  return [...ports].sort((a, b) => a - b);
}

function intEnv(env: NodeJS.ProcessEnv, name: string, def: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max} (got "${raw}")`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: intEnv(env, "PORT", 4100, 1, 65535),
    intervalMs: intEnv(env, "INTERVAL_SECONDS", 30, 10, 3600) * 1000,
    scanPorts: parsePortSpec(env.SCAN_PORTS?.trim() || DEFAULT_SCAN_PORTS),
    connectTimeoutMs: intEnv(env, "CONNECT_TIMEOUT_MS", 400, 50, 5000),
    probeTimeoutMs: intEnv(env, "CHECK_TIMEOUT_MS", 5000, 500, 30_000),
    slowMs: intEnv(env, "SLOW_MS", 1000, 50, 60_000),
    historySize: intEnv(env, "HISTORY_SIZE", 120, 10, 2000),
    forgetAfterMs: intEnv(env, "FORGET_AFTER_MINUTES", 60, 1, 10_080) * 60_000,
    rediscoverMs: 10 * 60_000,
    nonHttpRetryMs: 5 * 60_000,
    maxScanConcurrency: 300,
    maxProbeConcurrency: 16,
  };
}
