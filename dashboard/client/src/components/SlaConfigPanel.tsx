/** FR5: user sets SLA thresholds; breaches are listed with colour + icon + text. */
import { useState } from "react";
import type { SlaBreach, SlaThresholds } from "../types";

interface Props {
  thresholds: SlaThresholds;
  onSave: (t: SlaThresholds) => void;
  breaches: SlaBreach[];
}

export function SlaConfigPanel({ thresholds, onSave, breaches }: Props) {
  const [maxMs, setMaxMs] = useState(String(thresholds.maxResponseTimeMs));
  const [minUp, setMinUp] = useState(String(thresholds.minUptimePercent));
  const ms = Number(maxMs), up = Number(minUp);
  const valid = Number.isFinite(ms) && ms > 0 && Number.isFinite(up) && up >= 0 && up <= 100;

  return (
    <section className="two-col">
      <div className="panel">
        <h3>SLA thresholds</h3>
        <label className="field">Max avg response time (ms)
          <input type="number" min={1} value={maxMs} onChange={e => setMaxMs(e.target.value)} />
        </label>
        <label className="field">Min uptime (%)
          <input type="number" min={0} max={100} step={0.1} value={minUp}
                 onChange={e => setMinUp(e.target.value)} />
        </label>
        {!valid && <p className="error">Enter a response time above 0 and an uptime between 0 and 100.</p>}
        <button disabled={!valid}
                onClick={() => onSave({ maxResponseTimeMs: ms, minUptimePercent: up })}>
          Save thresholds
        </button>
      </div>
      <div className="panel">
        <h3>SLA breaches ({breaches.length})</h3>
        {breaches.length === 0
          ? <p className="muted">{"\u2714"} All endpoints are within the configured thresholds.</p>
          : <ul className="breaches">
              {breaches.map((b, i) => (
                <li key={`${b.endpointId}-${b.kind}-${i}`}>
                  <span aria-hidden="true">{"\u26A0"}</span>{" "}
                  <strong>{b.endpointName}</strong> <span className="muted">{b.message}</span>
                </li>
              ))}
            </ul>}
      </div>
    </section>
  );
}
