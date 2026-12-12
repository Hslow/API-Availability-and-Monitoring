/**
 * FR2 + FR3: colour-coded cards with uptime %.
 * Status is always shown by colour AND icon AND text (NFR4).
 * Paused endpoints (disabled in the backend) are shown as PAUSED instead of a stale UP/DOWN.
 *
 * Endpoint management lives here too: "Add endpoint" (with Test now), and Edit / Pause-Resume /
 * Delete on every card. Delete asks for confirmation inside the card first.
 */
import { useState } from "react";
import type { ChecksByEndpoint } from "../utils/metrics";
import type { CheckResult, LatestCheck, MonitoredEndpoint, UptimeWindow } from "../types";
import { avgResponseMs, calcUptimePercent, checksInWindow } from "../utils/metrics";
import { formatInterval, timeAgo } from "../utils/format";
import {
  ApiError, METHODS, createEndpoint, deleteEndpoint, setEndpointEnabled, updateEndpoint,
  type EndpointInput, type HttpMethod,
} from "../api/endpoints";
import { EndpointForm } from "./EndpointForm";
import { AddEndpointPanel } from "./AddEndpointPanel";

interface Props {
  endpoints: MonitoredEndpoint[];
  byEndpoint: ChecksByEndpoint;
  window: UptimeWindow;
  /** Re-fetches from the backend; resolves once the new list is on screen. */
  onChanged?: () => Promise<void>;
  /** Set when the endpoint list could not be loaded at all (so "no endpoints" isn't claimed). */
  loadError?: string | null;
  /** Mentions the Discovered tab in the first-run state when local discovery is on. */
  discoveryOn?: boolean;
}

const noop = async () => {};

/** Whichever is newer: the endpoint row's joined "latest check", or the newest loaded history row. */
function newestKnown(e: MonitoredEndpoint, list: CheckResult[]): LatestCheck | null {
  const fromHistory = list.length ? list[list.length - 1] : null;
  if (!fromHistory) return e.lastCheck;
  if (!e.lastCheck || fromHistory.ts >= e.lastCheck.ts) return fromHistory;
  return e.lastCheck;
}

const asMethod = (m: string): HttpMethod =>
  (METHODS as readonly string[]).includes(m.toUpperCase()) ? (m.toUpperCase() as HttpMethod) : "GET";

export function StatusBoard({ endpoints, byEndpoint, window, onChanged = noop, loadError = null, discoveryOn = false }: Props) {
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function add(input: EndpointInput) {
    await createEndpoint(input);
    await onChanged();
    setAdding(false);
    setNotice(`Now monitoring ${input.url}. The first check runs within ${formatInterval(input.intervalSeconds)}.`);
  }

  async function imported(count: number) {
    await onChanged();
    setAdding(false);
    setNotice(`Imported ${count} endpoint${count === 1 ? "" : "s"}. Their first checks start within their check intervals.`);
  }

  const existingUrls = endpoints.map(e => e.url);

  if (endpoints.length === 0) {
    if (loadError) {
      return (
        <div className="panel empty-state">
          <h2>Couldn't load your endpoints</h2>
          <p className="muted">The dashboard will keep retrying automatically. Check that the backend is running.</p>
        </div>
      );
    }
    return (
      <section className="panel empty-state" aria-labelledby="first-endpoint">
        <h2 id="first-endpoint">Add your first endpoint</h2>
        <p className="muted">
          Enter the URL of an API you want to watch. Use <strong>Test now</strong> to check it responds,
          then save it. It will be checked on a schedule and you'll see its uptime and response times here.
        </p>
        <AddEndpointPanel submitLabel="Start monitoring" onSubmit={add} existingUrls={existingUrls} onImported={imported} autoFocus />
        {discoveryOn && (
          <p className="muted small">Tip: the <strong>Discovered</strong> tab lists APIs already running on this computer, so you can add them with one click.</p>
        )}
      </section>
    );
  }

  const now = Date.now();
  return (
    <>
      <div className="board-bar">
        <span className="muted small">{endpoints.length} endpoint{endpoints.length === 1 ? "" : "s"}</span>
        {!adding && <button onClick={() => { setAdding(true); setNotice(null); }}>+ Add endpoint</button>}
      </div>
      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button className="link" onClick={() => setNotice(null)} aria-label="Dismiss">Dismiss</button>
        </div>
      )}
      {adding && (
        <section className="panel add-panel" aria-label="Add endpoint">
          <h3>Add endpoint</h3>
          <AddEndpointPanel
            submitLabel="Add endpoint" onSubmit={add} onCancel={() => setAdding(false)}
            existingUrls={existingUrls} onImported={imported} autoFocus
          />
        </section>
      )}
      <div className="grid">
        {endpoints.map(e => (
          <EndpointCard key={e.id} e={e} list={byEndpoint.get(e.id) ?? []} window={window} now={now} onChanged={onChanged} />
        ))}
      </div>
    </>
  );
}

interface CardProps {
  e: MonitoredEndpoint;
  list: CheckResult[];
  window: UptimeWindow;
  now: number;
  onChanged: () => Promise<void>;
}

function EndpointCard({ e, list, window, now, onChanged }: CardProps) {
  const [mode, setMode] = useState<"view" | "edit" | "confirm-delete">("view");
  const [busy, setBusy] = useState<"pause" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const last = newestKnown(e, list);
  const inWindow = checksInWindow(list, window, now);
  const uptime = calcUptimePercent(list, window, now);
  const avg = avgResponseMs(inWindow);

  const state: "paused" | "unknown" | "up" | "down" =
    !e.enabled ? "paused" : last === null ? "unknown" : last.isUp ? "up" : "down";
  const label = { paused: "PAUSED", unknown: "NO DATA", up: "UP", down: "DOWN" }[state];
  const icon = { paused: "⏸", unknown: "?", up: "✔", down: "✖" }[state];
  const overdue = e.enabled && last !== null && now - last.ts > e.intervalSeconds * 3000 + 60_000;

  async function run(kind: "pause" | "delete", action: () => Promise<void>) {
    setBusy(kind); setError(null);
    try {
      await action();
      await onChanged();
      if (kind === "delete") return;          // the card is about to disappear
      setMode("view");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      if (err instanceof ApiError && err.status === 404) void onChanged();   // deleted elsewhere
    }
    setBusy(null);
  }

  if (mode === "edit") {
    return (
      <article className="card editing" aria-label={`Edit ${e.name}`}>
        <h3>Edit endpoint</h3>
        <EndpointForm
          initial={{ url: e.url, method: asMethod(e.method), intervalSeconds: e.intervalSeconds, alertEmail: e.alertEmail ?? "", alertThreshold: e.alertThreshold }}
          submitLabel="Save changes"
          onSubmit={async input => { await updateEndpoint(e.id, input); await onChanged(); setMode("view"); }}
          onCancel={() => setMode("view")}
          autoFocus
        />
      </article>
    );
  }

  return (
    <article className={`card ${state}`} aria-busy={busy !== null}>
      <header className="status">
        <span className="dot" aria-hidden="true">{icon}</span>
        <span>{label}</span>
        {state === "down" && last && (
          <span className="chip">{last.classification}{last.statusCode ? ` · HTTP ${last.statusCode}` : ""}</span>
        )}
      </header>
      <h3 title={e.url}>{e.name}</h3>
      <p className="muted small">{e.method} {"·"} every {formatInterval(e.intervalSeconds)}</p>
      <p className="muted small alert-to" title="Where failure alerts are emailed">
        {"✉"} {e.alertEmail ? <>Alerts to <strong>{e.alertEmail}</strong></> : "No alert email set"}
        {" · "}after {e.alertThreshold} failed check{e.alertThreshold === 1 ? "" : "s"} in a row
      </p>
      <dl>
        <dt>Uptime ({window})</dt><dd>{uptime === null ? "—" : `${uptime}%`}</dd>
        <dt>Avg response</dt><dd>{avg ? `${avg} ms` : "—"}</dd>
        <dt>Last check</dt><dd>{last ? timeAgo(last.ts, now) : state === "unknown" ? "waiting for first check" : "—"}</dd>
      </dl>
      {overdue && <p className="overdue">{"⚠"} No check received for {timeAgo(last!.ts, now).replace(" ago", "")}</p>}

      {mode === "confirm-delete" ? (
        <div className="confirm" role="alertdialog" aria-label={`Delete ${e.name}?`}>
          <p><strong>Delete this endpoint?</strong> Monitoring stops and its check history and alerts are removed permanently.</p>
          <div className="card-actions">
            <button className="ghost" onClick={() => { setMode("view"); setError(null); }} disabled={busy !== null} autoFocus>Cancel</button>
            <button className="danger" onClick={() => run("delete", () => deleteEndpoint(e.id))} disabled={busy !== null}>
              {busy === "delete" ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      ) : (
        <div className="card-actions">
          <button className="ghost" onClick={() => { setMode("edit"); setError(null); }} disabled={busy !== null}>Edit</button>
          <button className="ghost" onClick={() => run("pause", () => setEndpointEnabled(e.id, !e.enabled))} disabled={busy !== null}>
            {busy === "pause" ? (e.enabled ? "Pausing…" : "Resuming…") : e.enabled ? "Pause" : "Resume"}
          </button>
          <button className="ghost danger-text" onClick={() => { setMode("confirm-delete"); setError(null); }} disabled={busy !== null}>Delete</button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </article>
  );
}
