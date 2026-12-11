/**
 * "Email settings": choose the Gmail account that SENDS alert emails, without editing files.
 *  - The App password is checked with Gmail before it is saved (so typos are caught at once).
 *  - It is stored encrypted on the server and never shown again or sent back to this page.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isEmail } from "../api/endpoints";
import {
  getEmailLog, isAppPassword, removeEmailSettings, saveEmailSettings,
  type EmailLogEntry, type EmailSettingsStatus,
} from "../api/emailSettings";

interface Props {
  status: EmailSettingsStatus | null;
  onClose: () => void;
  onChanged: (s: EmailSettingsStatus) => void;
}

const APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords";

export function EmailSettingsPanel({ status, onClose, onChanged }: Props) {
  const id = useId();
  const firstField = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(status?.source === "dashboard" && status.sender ? status.sender : "");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ address?: string; password?: string }>({});
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => { firstField.current?.focus(); }, []);

  // Recent emails (alerts + test emails): proof of what was actually sent, and why not if it failed.
  const [log, setLog] = useState<EmailLogEntry[] | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const refreshLog = () => {
    getEmailLog(10).then(rows => { setLog(rows); setLogError(null); })
      .catch(e => setLogError(e instanceof Error ? e.message : "Could not load the email history."));
  };
  useEffect(refreshLog, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function save(ev: FormEvent) {
    ev.preventDefault();
    const errs: typeof errors = {};
    if (!isEmail(address)) errs.address = "Enter the full Gmail address, like name@gmail.com.";
    if (!isAppPassword(password)) {
      errs.password = password.trim()
        ? "An App password is 16 letters (shown as 4 groups of 4). Your normal Gmail password won't work."
        : "Paste the 16-letter App password from your Google Account.";
    }
    setErrors(errs);
    setResult(null);
    if (errs.address || errs.password) return;
    setBusy("save");
    try {
      const s = await saveEmailSettings(address, password);
      setPassword("");                  // don't keep the secret in the page any longer than needed
      setShow(false);
      onChanged(s);
      setResult({ ok: true, text: `Signed in to Gmail successfully. Alert emails will now be sent from ${s.sender}.` });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : "The settings could not be saved." });
    } finally { setBusy(null); }
  }

  async function remove() {
    setBusy("remove"); setResult(null);
    try {
      const s = await removeEmailSettings();
      onChanged(s);
      setAddress(""); setPassword(""); setConfirmRemove(false);
      setResult({ ok: true, text: "The saved Gmail account was removed from this server." });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : "Could not remove the saved account." });
    } finally { setBusy(null); }
  }

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="panel dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
        <header className="dialog-head">
          <h2 id={`${id}-title`}>Email settings</h2>
          <button type="button" className="ghost" onClick={onClose} disabled={busy !== null} aria-label="Close email settings">Close</button>
        </header>

        <p className={`sender-status ${status?.configured ? "ok" : "warn"}`} role="status">
          {status?.configured
            ? <>{"✔"} Alert emails are sent from <strong>{status.sender}</strong>{status.source === "env" ? " (set in backend/.env)" : ""}.</>
            : <>{"⚠"} Alert emails can't be sent yet. Alerts are still recorded, but nobody is emailed.</>}
        </p>
        {status && !status.configured && status.problem && !/No Gmail account is set up/.test(status.problem) && (
          <p className="muted small">{status.problem}</p>
        )}

        <h3>{status?.source === "dashboard" ? "Change the sending Gmail account" : "Send alerts from a Gmail account"}</h3>
        <ol className="steps small">
          <li>Turn on <strong>2-Step Verification</strong> for the Google account (Google Account &gt; Security).</li>
          <li>Open <a href={APP_PASSWORDS_URL} target="_blank" rel="noopener noreferrer">App passwords</a>, create one named e.g. "API Monitor", and copy the 16 letters.</li>
          <li>Paste it below. Your normal Gmail password won't work, and isn't needed.</li>
        </ol>

        <form onSubmit={save} noValidate>
          <label className="field" htmlFor={`${id}-addr`}>Gmail address
            <input
              ref={firstField} id={`${id}-addr`} type="email" autoComplete="username" spellCheck={false}
              placeholder="name@gmail.com" value={address}
              aria-invalid={errors.address ? true : undefined}
              onChange={e => { setAddress(e.target.value); setErrors(x => ({ ...x, address: undefined })); }}
            />
          </label>
          {errors.address && <p className="field-error">{errors.address}</p>}

          <label className="field" htmlFor={`${id}-pw`}>App password</label>
          <div className="pw-row">
            <input
              id={`${id}-pw`} type={show ? "text" : "password"} autoComplete="new-password" spellCheck={false}
              placeholder={status?.source === "dashboard" ? "Saved (hidden). Paste a new one to replace it" : "abcd efgh ijkl mnop"}
              value={password}
              aria-invalid={errors.password ? true : undefined}
              onChange={e => { setPassword(e.target.value); setErrors(x => ({ ...x, password: undefined })); }}
            />
            <button type="button" className="ghost" onClick={() => setShow(s => !s)} aria-pressed={show}>{show ? "Hide" : "Show"}</button>
          </div>
          {errors.password && <p className="field-error">{errors.password}</p>}

          <p className="muted small security-note">
            {"🔒"} The App password is checked with Gmail, then stored <strong>encrypted</strong> on this server.
            It is never shown again or sent back to this page, and you can revoke it any time in your Google Account.
          </p>

          {result && <p className={result.ok ? "test-result ok" : "test-result bad"} role={result.ok ? "status" : "alert"}>{result.text}</p>}

          <div className="dialog-actions">
            {status?.source === "dashboard" && !confirmRemove && (
              <button type="button" className="ghost danger-text" onClick={() => setConfirmRemove(true)} disabled={busy !== null}>Remove saved account</button>
            )}
            {confirmRemove && (
              <span className="confirm-inline">
                Stop sending alert emails from {status?.sender}?{" "}
                <button type="button" className="ghost" onClick={() => setConfirmRemove(false)} disabled={busy !== null}>Keep</button>{" "}
                <button type="button" className="danger" onClick={remove} disabled={busy !== null}>{busy === "remove" ? "Removing…" : "Remove"}</button>
              </span>
            )}
            <button type="submit" disabled={busy !== null}>{busy === "save" ? "Checking with Gmail…" : "Save & check sign-in"}</button>
          </div>
        </form>

        <div className="email-log-head">
          <h3>Recent emails</h3>
          <button type="button" className="link" onClick={refreshLog}>Refresh</button>
        </div>
        {logError && <p className="error small">{logError}</p>}
        {log && log.length === 0 && (
          <p className="muted small">No emails sent yet. Use <strong>Send test email</strong> on an endpoint to try it.</p>
        )}
        {log && log.length > 0 && (
          <ul className="email-log">
            {log.map(r => (
              <li key={r.id} className={r.status}>
                <span className="email-log-status">{r.status === "sent" ? "✔ Sent" : "✖ Failed"}</span>
                <span className="email-log-main">
                  <strong>{r.recipient}</strong> <span className="muted">· {r.kind === "alert" ? "alert" : "test"} · {formatWhen(r.at)}</span>
                  {r.subject && <span className="small">{r.subject}</span>}
                  {r.status === "failed" && r.error && <span className="small error">{r.error}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted tiny">Stored encrypted on the server; kept for 90 days.</p>
      </section>
    </div>
  );
}

function formatWhen(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString();
}
