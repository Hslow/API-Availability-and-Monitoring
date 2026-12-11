/**
 * The engine. Every cycle (default 30 s):
 *   1. scan the loopback ports,
 *   2. identify any newly opened HTTP service and find its endpoints,
 *   3. health-check every known endpoint,
 *   4. keep a short history so the UI can show uptime and a latency trend.
 * Services that disappear stay on the list as DOWN for a while (a crashed API is exactly what you
 * want to notice) and are forgotten after FORGET_AFTER_MINUTES.
 */
import type { Config, LoopbackHost } from "./config.js";
import { identifyService, type EndpointMode, type EndpointSpec, type ServiceInfo, type ServiceKind } from "./discovery.js";
import { classify, HEALTH_RANK, isAvailable, type Health } from "./health.js";
import { httpProbe, type ProbeResult } from "./probe.js";
import { scanLoopback } from "./scanner.js";

/* ----------------------------------------------------------------------- public view types */
export interface EndpointView {
  path: string;
  url: string;
  mode: EndpointMode;
  health: Health;
  statusCode: number | null;
  ms: number | null;
  note?: string;
  uptimePercent: number | null;   // share of kept checks where it answered correctly
  checks: number;
  since: number;                  // when the current health state began (epoch ms)
  spark: (number | null)[];       // recent response times; null where it was down
}
export interface ServiceView {
  port: number;
  host: LoopbackHost;
  url: string;
  kind: ServiceKind;
  server?: string;
  health: Health;                 // the worst state among its endpoints
  firstSeen: number;
  lastSeen: number | null;        // last time its port was open
  endpoints: EndpointView[];
}
export interface StatusView {
  now: number;
  startedAt: number;
  intervalSeconds: number;
  scanning: boolean;
  nextScanAt: number | null;
  lastScan: { startedAt: number; finishedAt: number; durationMs: number; portsScanned: number; portsOpen: number } | null;
  summary: { services: number; endpoints: number; up: number; slow: number; error: number; down: number };
  services: ServiceView[];
}

/* ------------------------------------------------------------------------------ internals */
interface Sample { t: number; health: Health; statusCode: number | null; ms: number | null; note?: string }
interface EndpointState { spec: EndpointSpec; samples: Sample[]; since: number }
interface ServiceState {
  port: number; host: LoopbackHost; info: ServiceInfo; identifiedAt: number;
  firstSeen: number; lastSeen: number | null; closedSince: number | null;
  endpoints: Map<string, EndpointState>;
}

export interface Deps {
  scan: typeof scanLoopback;
  probe: typeof httpProbe;
  identify: typeof identifyService;
  now: () => number;
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

export class Monitor {
  private readonly deps: Deps;
  private readonly services = new Map<number, ServiceState>();
  private readonly nonHttp = new Map<number, number>();   // port -> retry-not-before
  private running = false;
  private stopped = false;
  private wake: (() => void) | null = null;
  private lastCycleStartedAt: number | null = null;
  private lastScan: StatusView["lastScan"] = null;
  private readonly startedAt: number;

  constructor(private readonly cfg: Config, private readonly selfPort: number, deps: Partial<Deps> = {}) {
    this.deps = { scan: scanLoopback, probe: httpProbe, identify: identifyService, now: Date.now, ...deps };
    this.startedAt = this.deps.now();
  }

  /* --------------------------------------------------------------------------- scheduling */
  start(): void { void this.loop(); }
  stop(): void { this.stopped = true; this.wake?.(); }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const t0 = this.deps.now();
      await this.runCycle();
      const wait = Math.max(0, this.cfg.intervalMs - (this.deps.now() - t0));
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, wait);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      this.wake = null;
    }
  }

  /** "Scan now" button. Ignored while a cycle is running or one just started (protects the services). */
  triggerScan(): { started: boolean; reason?: string } {
    if (this.running) return { started: false, reason: "a scan is already running" };
    if (this.lastCycleStartedAt !== null && this.deps.now() - this.lastCycleStartedAt < 3000) {
      return { started: false, reason: "a scan just started; try again in a moment" };
    }
    this.wake?.();
    return { started: true };
  }

  /* ------------------------------------------------------------------------------ a cycle */
  async runCycle(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const startedAt = this.deps.now();
    this.lastCycleStartedAt = startedAt;
    try {
      const ports = this.cfg.scanPorts.filter(p => p !== this.selfPort);
      const open = await this.deps.scan(ports, { timeoutMs: this.cfg.connectTimeoutMs, concurrency: this.cfg.maxScanConcurrency });

      // 1) identify new (or due-for-recheck) open ports
      const toIdentify: Array<[number, LoopbackHost]> = [];
      for (const [port, host] of open) {
        const svc = this.services.get(port);
        if (svc) {
          svc.host = host; svc.lastSeen = startedAt; svc.closedSince = null;
          if (startedAt - svc.identifiedAt >= this.cfg.rediscoverMs) toIdentify.push([port, host]);
        } else if ((this.nonHttp.get(port) ?? 0) <= startedAt) {
          toIdentify.push([port, host]);
        }
      }
      await pool(toIdentify, this.cfg.maxProbeConcurrency, async ([port, host]) => {
        const info = await this.deps.identify(host, port, this.cfg, this.deps.probe);
        if (!info) { this.nonHttp.set(port, startedAt + this.cfg.nonHttpRetryMs); return; }
        this.nonHttp.delete(port);
        this.merge(port, host, info, startedAt);
      });

      // 2) health-check every endpoint of every known service
      const jobs: Array<{ svc: ServiceState; ep: EndpointState }> = [];
      for (const svc of this.services.values()) for (const ep of svc.endpoints.values()) jobs.push({ svc, ep });
      await pool(jobs, this.cfg.maxProbeConcurrency, async ({ svc, ep }) => {
        const portOpen = open.has(svc.port);
        const result: ProbeResult = portOpen
          ? await this.deps.probe({ host: svc.host, port: svc.port, path: ep.spec.path, timeoutMs: this.cfg.probeTimeoutMs })
          : { responded: false, statusCode: null, ms: 0, failure: "refused" };
        this.record(ep, result, this.deps.now());
      });

      // 3) forget services that have been gone for a long time
      for (const [port, svc] of this.services) {
        if (open.has(port)) continue;
        svc.closedSince ??= startedAt;
        if (startedAt - svc.closedSince >= this.cfg.forgetAfterMs) this.services.delete(port);
      }
      for (const port of this.nonHttp.keys()) if (!open.has(port)) this.nonHttp.delete(port);

      const finishedAt = this.deps.now();
      this.lastScan = { startedAt, finishedAt, durationMs: finishedAt - startedAt, portsScanned: ports.length, portsOpen: open.size };
    } finally {
      this.running = false;
    }
  }

  private merge(port: number, host: LoopbackHost, info: ServiceInfo, now: number): void {
    let svc = this.services.get(port);
    if (!svc) {
      svc = { port, host, info, identifiedAt: now, firstSeen: now, lastSeen: now, closedSince: null, endpoints: new Map() };
      this.services.set(port, svc);
    }
    svc.info = info; svc.identifiedAt = now; svc.host = host;
    for (const spec of info.endpoints) {
      if (!svc.endpoints.has(spec.path)) svc.endpoints.set(spec.path, { spec, samples: [], since: now });
    }
  }

  private record(ep: EndpointState, r: ProbeResult, t: number): void {
    const { health, note } = classify(ep.spec.mode, r, this.cfg.slowMs);
    const previous = ep.samples[ep.samples.length - 1];
    if (!previous || previous.health !== health) ep.since = t;
    ep.samples.push({ t, health, statusCode: r.statusCode, ms: r.responded ? r.ms : null, note });
    if (ep.samples.length > this.cfg.historySize) ep.samples.splice(0, ep.samples.length - this.cfg.historySize);
  }

  /* ------------------------------------------------------------------------------- views */
  getStatus(): StatusView {
    const now = this.deps.now();
    const services: ServiceView[] = [];
    const summary = { services: 0, endpoints: 0, up: 0, slow: 0, error: 0, down: 0 };

    for (const svc of [...this.services.values()].sort((a, b) => a.port - b.port)) {
      const endpoints: EndpointView[] = [];
      for (const ep of svc.endpoints.values()) {
        const last = ep.samples[ep.samples.length - 1];
        if (!last) continue;                                   // identified, first check still pending
        const available = ep.samples.filter(s => isAvailable(s.health)).length;
        endpoints.push({
          path: ep.spec.path,
          url: `http://localhost:${svc.port}${ep.spec.path}`,
          mode: ep.spec.mode,
          health: last.health, statusCode: last.statusCode, ms: last.ms, note: last.note,
          uptimePercent: Math.round((available / ep.samples.length) * 1000) / 10,
          checks: ep.samples.length, since: ep.since,
          spark: ep.samples.slice(-30).map(s => s.ms),
        });
        summary.endpoints++; summary[last.health]++;
      }
      if (endpoints.length === 0) continue;
      const worst = endpoints.reduce((w, e) => (HEALTH_RANK[e.health] > HEALTH_RANK[w] ? e.health : w), "up" as Health);
      services.push({
        port: svc.port, host: svc.host, url: `http://localhost:${svc.port}/`, kind: svc.info.kind, server: svc.info.server,
        health: worst, firstSeen: svc.firstSeen, lastSeen: svc.lastSeen, endpoints,
      });
      summary.services++;
    }
    return {
      now, startedAt: this.startedAt, intervalSeconds: this.cfg.intervalMs / 1000,
      scanning: this.running,
      nextScanAt: this.lastCycleStartedAt === null ? null : this.lastCycleStartedAt + this.cfg.intervalMs,
      lastScan: this.lastScan, summary, services,
    };
  }
}
