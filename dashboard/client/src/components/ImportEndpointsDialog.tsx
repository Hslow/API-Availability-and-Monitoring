/**
 * Bulk import window: shows the imported file as editable text, counts invalid records live
 * ("5/30" = 5 invalid out of 30), puts the cursor straight on the first invalid record, and
 * "Next invalid" jumps to the next one. "Add endpoints" turns green and becomes clickable
 * once nothing is invalid; it then adds every record, one by one.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, createEndpoint } from "../api/endpoints";
import { keepRecords, lineOf, parseImport, type ImportKind, type ImportRecord } from "../utils/endpointImport";

interface Props {
  fileName: string;
  kind: ImportKind;
  initialText: string;
  /** URLs already monitored, so they are flagged before anything is sent. */
  existingUrls: string[];
  onClose: () => void;
  /** Called after an import run that added at least one endpoint. */
  onImported: (added: number) => Promise<void> | void;
}

const RATE_LIMIT_WAIT_MS = 15_000;
const MAX_RATE_LIMIT_WAITS = 8;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The record the cursor is in (or the nearest one after it). */
function recordAt(records: ImportRecord[], pos: number): ImportRecord | null {
  return records.find(r => pos >= r.start && pos <= r.end) ?? null;
}

export function ImportEndpointsDialog({ fileName, kind, initialText, existingUrls, onClose, onImported }: Props) {
  const [text, setText] = useState(initialText);
  const [caret, setCaret] = useState(0);
  const [serverErrors, setServerErrors] = useState<Map<string, string>>(new Map());
  const [progress, setProgress] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  /** Bumped whenever the cursor should jump to the first invalid record (open, after a run). */
  const [jump, setJump] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);

  const parsed = useMemo(() => parseImport(text, kind, existingUrls, serverErrors), [text, kind, existingUrls, serverErrors]);
  const total = parsed.records.length;
  const invalid = parsed.records.filter(r => r.errors.length > 0);
  const ready = total > 0 && invalid.length === 0;
  const busy = progress !== null;
  const current = recordAt(parsed.records, caret);

  /** Puts the cursor at `pos` and scrolls the box so that line is in view. */
  function moveTo(pos: number) {
    const el = area.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(pos, pos);
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.scrollTop = Math.max(0, (lineOf(el.value, pos) - 3) * lh);
    el.scrollLeft = 0;
    setCaret(pos);
  }

  function nextInvalid() {
    if (!invalid.length) return;
    const from = area.current?.selectionStart ?? caret;
    const inside = recordAt(parsed.records, from);
    // Skip past the record the cursor is in, then wrap around to the top.
    const after = invalid.find(r => r.start > (inside ? inside.end - 1 : from)) ?? invalid[0];
    moveTo(after.focus);
  }

  // Open straight on the first invalid record (not on record 1 when record 1 is fine).
  useLayoutEffect(() => {
    if (invalid.length) moveTo(invalid[0].focus);
    else area.current?.focus();
    // Only when the window opens or the text is replaced after an import run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  useEffect(() => () => { cancelled.current = true; }, []);

  async function addOne(r: ImportRecord, label: string): Promise<string | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        await createEndpoint(r.input);
        return null;
      } catch (e) {
        const rateLimited = e instanceof ApiError && e.status === 429 && !/maximum number/i.test(e.message);
        if (rateLimited && attempt < MAX_RATE_LIMIT_WAITS && !cancelled.current) {
          setProgress(`${label} Waiting: the backend accepts 30 new endpoints a minute…`);
          await sleep(RATE_LIMIT_WAIT_MS);
          continue;
        }
        return e instanceof Error ? e.message : "Could not add this endpoint.";
      }
    }
  }

  async function importAll() {
    if (!ready || busy) return;
    const records = parsed.records;
    const failed: { r: ImportRecord; msg: string }[] = [];
    let added = 0;
    for (let i = 0; i < records.length; i++) {
      if (cancelled.current) return;
      const label = `Adding ${i + 1} of ${records.length}…`;
      setProgress(label);
      const msg = await addOne(records[i], label);
      if (msg) failed.push({ r: records[i], msg }); else added++;
    }
    setProgress(null);
    if (added > 0) await onImported(added);
    if (!failed.length) { onClose(); return; }
    // Keep only the records the backend refused, each with its reason, so they can be fixed.
    setServerErrors(new Map(failed.map(f => [f.r.raw, f.msg])));
    setText(keepRecords(parsed, failed.map(f => f.r), text));
    setSummary(`${added} added. ${failed.length} couldn't be added. They are listed below with the reason.`);
    setJump(j => j + 1);
  }

  const trackCaret = () => setCaret(area.current?.selectionStart ?? 0);

  return (
    <div className="overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="panel dialog import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header className="dialog-head">
          <h2 id="import-title">Import endpoints <span className="muted small">{fileName}</span></h2>
          <span
            className={`import-count ${ready ? "ok" : invalid.length ? "bad" : ""}`}
            aria-label={`${invalid.length} invalid out of ${total} endpoint records`}
            title="Invalid records / total records"
          >
            {invalid.length}/{total}
          </span>
        </header>

        {summary && <p className="test-result bad small" role="status">{summary}</p>}

        <div className="import-issue small" aria-live="polite">
          {total === 0 ? (
            <span className="error">No endpoint records found. {kind === "csv"
              ? "Put one endpoint per row, URL in the first column."
              : 'Put each endpoint between "[" and "]", one detail per line.'}</span>
          ) : current && current.errors.length ? (
            <span className="error"><strong>Record {current.index + 1}, line {current.line}:</strong> {current.errors.join(" ")}</span>
          ) : current ? (
            <span className="muted">Record {current.index + 1}: OK ({current.input.method} {current.input.url}, every {current.input.intervalSeconds} s{current.input.alertEmail ? `, alerts to ${current.input.alertEmail}` : ", default alert email"}, alert after {current.input.alertThreshold})</span>
          ) : invalid.length ? (
            <span className="muted">Press <strong>Next invalid</strong> to go to the next record that needs fixing.</span>
          ) : (
            <span className="muted">All records are valid.</span>
          )}
        </div>

        <textarea
          ref={area}
          className="import-text"
          value={text}
          wrap="off"
          spellCheck={false}
          rows={14}
          readOnly={busy}
          aria-label="Endpoint records from the file"
          onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart); }}
          onSelect={trackCaret}
          onClick={trackCaret}
          onKeyUp={trackCaret}
        />

        <p className="muted small">
          Empty details use the defaults: GET, every 60 seconds, the default alert email, alert after 3 failed checks in a row.
        </p>

        <footer className="import-actions">
          <button type="button" className="ghost" onClick={nextInvalid} disabled={busy || invalid.length === 0}>Next invalid {"→"}</button>
          <span className="grow small muted" role="status">{progress}</span>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            type="button"
            className={`import-add ${ready ? "ready" : ""}`}
            onClick={importAll}
            disabled={!ready || busy}
            title={ready ? undefined : "Fix every invalid record first"}
          >
            {busy ? "Adding…" : total === 1 ? "Add endpoint" : "Add endpoints"}
          </button>
        </footer>
      </section>
    </div>
  );
}
