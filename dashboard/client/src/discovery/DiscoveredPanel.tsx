/**
 * "Discovered" tab: what is running on THIS computer right now (found automatically, nothing to
 * register), with one click to promote an endpoint to a permanent monitored endpoint - after that
 * it gets stored history, uptime %, SLA checks and reports like any other endpoint.
 */
import { useState } from "react";
import { registerEndpoint } from "./api";
import { ago, fmtMs, inSeconds, KIND_LABEL } from "./format";
import { HealthPill } from "./HealthPill";
import { Sparkline } from "./Sparkline";
import type { StatusView } from "./types";
import { monitorUrl, localKey } from "./urls";

interface Props {
  status: StatusView | null;
  receivedAt: number;
  now: number;
  error: string | null;
  /** keys (see urls.ts) of local endpoints already stored in the backend */
  monitored: Set<string>;
  scanNow: () => Promise<string | null>;
  onRegistered: () => void;
}

const INTERVALS = [30, 60, 300, 900];

export function DiscoveredPanel({ status, receivedAt, now, error, monitored, scanNow, onRegistered }: Props) {
  const [interval, setIntervalS] = useState(60);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const [scanMsg, setScanMsg] = useState<string | null>(null);

  async function monitor(url: string) {
    setBusy(url); setNotice(null);
    try {
      const r = await registerEndpoint(url, interval);
      setNotice({ text: r.duplicate ? `${url} was already being monitored.` : `Now monitoring ${url} every ${interval} s.`, bad: false });
      onRegistered();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : "Could not register the endpoint.", bad: true });
    } finally { setBusy(null); }
  }

  if (!status) {
    return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Looking for services on this computer&hellip;</p>;
  }
  const s = status.summary;
  const sinceScan = status.lastScan ? ago(now - status.lastScan.finishedAt) : "not yet";
  const nextIn = status.scanning ? "scanning now" : status.nextScanAt ? `next scan in ${inSeconds(status.nextScanAt - status.now - (now - receivedAt))}` : "";

  return (
    <section aria-label="Services discovered on this computer">
      {error && <div className="banner" role="alert"><strong>Discovery is not answering.</strong> {error}. Showing the last known data.</div>}
      <div className="panel disc-bar">
        <div>
          <strong>{s.services}</strong> service{s.services === 1 ? "" : "s"} &middot; <strong>{s.endpoints}</strong> endpoints &middot;{" "}
          <span className="ok">{s.up} up</span> &middot; {s.slow} slow &middot; {s.error} error &middot;{" "}
          <span className={s.down ? "error" : ""}>{s.down} down</span>
          <div className="muted small">Last scan {sinceScan}{nextIn ? ` · ${nextIn}` : ""} &middot; this computer only (127.0.0.1)</div>
        </div>
        <div className="row">
          <label className="field inline">Store checks every{" "}
            <select value={interval} onChange={e => setIntervalS(Number(e.target.value))}>
              {INTERVALS.map(v => <option key={v} value={v}>{v < 60 ? `${v} s` : `${v / 60} min`}</option>)}
            </select>
          </label>
          <button disabled={status.scanning} onClick={async () => setScanMsg(await scanNow())}>Check now</button>
        </div>
      </div>
      {scanMsg && <p className="muted small">{scanMsg}</p>}
      {notice && <p role="status" className={notice.bad ? "error" : "ok"}>{notice.text}</p>}

      {status.services.length === 0 && (
        <p className="muted">
          No web services found yet. Start any API on this computer (for example <code>npm run demo</code>, or your own project on a port such
          as 3000 or 8080) and it appears here within about {status.intervalSeconds} seconds.
        </p>
      )}

      {status.services.map(svc => (
        <article key={`${svc.host}:${svc.port}`} className={`card disc-card ${svc.health}`} aria-label={`localhost port ${svc.port}`}>
          <header className="disc-head">
            <h3><a href={svc.url} target="_blank" rel="noreferrer noopener">localhost:{svc.port}</a></h3>
            <span className="disc-kind">{KIND_LABEL[svc.kind]}</span>
            <HealthPill health={svc.health} />
          </header>
          <p className="muted small">
            {svc.server ? `${svc.server} · ` : ""}first seen {ago(now - svc.firstSeen)}
            {svc.lastSeen !== null && svc.health === "down" ? ` · last seen listening ${ago(now - svc.lastSeen)}` : ""}
          </p>
          <table>
            <thead><tr><th>Endpoint</th><th>Status</th><th>HTTP</th><th>Time</th><th>Uptime</th><th>Trend</th><th /></tr></thead>
            <tbody>
              {svc.endpoints.map(e => {
                const url = monitorUrl(svc, e);
                const key = localKey(url);
                const done = key !== null && monitored.has(key);
                return (
                  <tr key={e.path}>
                    <td className="path" title={e.url}>{e.path}{e.note && <div className="note">{e.note}</div>}</td>
                    <td><HealthPill health={e.health} /><div className="muted tiny">{ago(now - e.since)}</div></td>
                    <td>{e.statusCode ?? "—"}</td>
                    <td>{fmtMs(e.ms)}</td>
                    <td>{e.uptimePercent === null ? "—" : `${e.uptimePercent}%`}<div className="muted tiny">{e.checks} checks</div></td>
                    <td><Sparkline values={e.spark} /></td>
                    <td>
                      {done
                        ? <span className="ok small">{"✔"} Monitored</span>
                        : <button className="secondary" disabled={busy === url} onClick={() => void monitor(url)}>Monitor permanently</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </article>
      ))}
    </section>
  );
}
