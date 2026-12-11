/**
 * Add / edit form for a monitored endpoint: URL, HTTP method, check interval and how many failed
 * checks in a row raise an alert (default 3, report Section 4.7.4.4), plus a
 * "Test now" button that sends ONE request through the backend (same rules as a real check)
 * and shows the result before anything is saved - like Postman's Send.
 */
import { useId, useState, type FormEvent } from "react";
import { openEmailSettings } from "../api/emailSettings";
import {
  ApiError, DEFAULT_ALERT_THRESHOLD, MAX_ALERT_THRESHOLD, METHODS, isEmail, sendTestEmail, testEndpoint, validateInput,
  type EndpointInput, type FieldErrors, type HttpMethod, type TestResult,
} from "../api/endpoints";

/** Test now only needs the URL; pass a valid interval so only the URL is judged. */
const MIN_INTERVAL_FOR_TEST = 60;

const UNITS = [
  { label: "seconds", s: 1 },
  { label: "minutes", s: 60 },
  { label: "hours", s: 3600 },
] as const;

/** Picks the largest unit that represents the interval exactly (300 s -> 5 minutes). */
function splitInterval(seconds: number): { amount: string; unit: number } {
  const unit = [...UNITS].reverse().find(u => seconds % u.s === 0 && seconds >= u.s) ?? UNITS[0];
  return { amount: String(seconds / unit.s), unit: unit.s };
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function TestResultView({ result }: { result: TestResult }) {
  if (result.classification === "success") {
    return (
      <div className="test-result ok" role="status">
        <strong>{"✔"} Reachable</strong> HTTP {result.statusCode} {"·"} {result.responseTimeMs} ms {"·"} {formatBytes(result.payloadBytes)}
      </div>
    );
  }
  if (result.statusCode !== null) {
    const redirect = result.statusCode >= 300 && result.statusCode < 400;
    return (
      <div className="test-result bad" role="status">
        <strong>{"✖"} HTTP {result.statusCode}</strong> {"·"} {result.responseTimeMs} ms
        <div className="small">
          {redirect
            ? "The server answered with a redirect. Redirects aren't followed, so this would count as DOWN. Use the final URL instead."
            : "The server answered, but with an error status. If you save it now, it will show as DOWN."}
        </div>
      </div>
    );
  }
  return (
    <div className="test-result bad" role="status">
      <strong>{"✖"} No response</strong> {"·"} gave up after {result.responseTimeMs} ms
      <div className="small">{result.error ?? "The request failed before a response came back."}</div>
    </div>
  );
}

interface Props {
  initial?: EndpointInput;
  submitLabel: string;
  onSubmit: (input: EndpointInput) => Promise<void>;
  onCancel?: () => void;
  autoFocus?: boolean;
}

export function EndpointForm({ initial, submitLabel, onSubmit, onCancel, autoFocus }: Props) {
  const id = useId();
  const start = splitInterval(initial?.intervalSeconds ?? 60);
  const [url, setUrl] = useState(initial?.url ?? "");
  const [method, setMethod] = useState<HttpMethod>(initial?.method ?? "GET");
  const [amount, setAmount] = useState(start.amount);
  const [unit, setUnit] = useState<number>(start.unit);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [test, setTest] = useState<{ result: TestResult; url: string; method: HttpMethod } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [email, setEmail] = useState(initial?.alertEmail ?? "");
  const [threshold, setThreshold] = useState(String(initial?.alertThreshold ?? DEFAULT_ALERT_THRESHOLD));
  const [mail, setMail] = useState<{ ok: boolean; text: string; setup?: boolean } | null>(null);
  const [mailBusy, setMailBusy] = useState(false);

  const intervalSeconds = Math.round(Number(amount) * unit);
  const testIsCurrent = test !== null && test.url === url.trim() && test.method === method;

  async function runTest() {
    const errs = validateInput(url, MIN_INTERVAL_FOR_TEST);
    setFieldErrors(f => ({ ...f, url: errs.url }));
    if (errs.url) return;
    setBusy("test"); setTestError(null); setTest(null);
    try {
      const result = await testEndpoint(url, method);
      setTest({ result, url: url.trim(), method });
    } catch (e) {
      setTestError(e instanceof Error ? e.message : "The test could not be run.");
    } finally { setBusy(null); }
  }

  async function runTestEmail() {
    setMail(null);
    if (!email.trim()) { setFieldErrors(f => ({ ...f, email: "Enter an email address first." })); return; }
    if (!isEmail(email)) { setFieldErrors(f => ({ ...f, email: "Enter a valid email address, like name@company.com" })); return; }
    setMailBusy(true);
    try {
      const r = await sendTestEmail(email, url);
      setMail({ ok: true, text: `Test email sent to ${r.to}. Check that inbox (and its spam folder).` });
    } catch (e) {
      // The sending account is missing or Gmail refused it: offer to fix that right here.
      const setup = e instanceof ApiError && (e.code === "SMTP_NOT_CONFIGURED" || e.code === "SMTP_FAILED");
      setMail({ ok: false, text: e instanceof Error ? e.message : "The test email could not be sent.", setup });
    } finally { setMailBusy(false); }
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const alertThreshold = threshold.trim() === "" ? NaN : Number(threshold);
    const errs = validateInput(url, amount.trim() === "" ? NaN : intervalSeconds, email, alertThreshold);
    setFieldErrors(errs);
    setFormError(null);
    if (errs.url || errs.interval || errs.email || errs.threshold) return;
    setBusy("save");
    try {
      await onSubmit({ url: url.trim(), method, intervalSeconds, alertEmail: email.trim(), alertThreshold });
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
      setBusy(null);
      return;
    }
    setBusy(null);
  }

  return (
    <form className="endpoint-form" onSubmit={submit} noValidate aria-busy={busy !== null}>
      <div className="form-row">
        <label className="field method" htmlFor={`${id}-method`}>Method
          <select id={`${id}-method`} value={method} onChange={e => setMethod(e.target.value as HttpMethod)}>
            {METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label className="field grow" htmlFor={`${id}-url`}>URL
          <input
            id={`${id}-url`} type="url" inputMode="url" placeholder="https://api.example.com/health" value={url}
            autoFocus={autoFocus} spellCheck={false} autoComplete="off"
            aria-invalid={fieldErrors.url ? true : undefined} aria-describedby={fieldErrors.url ? `${id}-url-err` : undefined}
            onChange={e => { setUrl(e.target.value); if (fieldErrors.url) setFieldErrors(f => ({ ...f, url: undefined })); }}
          />
          {fieldErrors.url && <span id={`${id}-url-err`} className="field-error">{fieldErrors.url}</span>}
        </label>
        <button type="button" className="test-btn" onClick={runTest} disabled={busy !== null}>
          {busy === "test" ? "Testing…" : "Test now"}
        </button>
      </div>

      {testIsCurrent && <TestResultView result={test.result} />}
      {test && !testIsCurrent && <p className="muted small">The URL or method changed since the last test. Test again to check it.</p>}
      {testError && <p className="error small" role="alert">{testError}</p>}

      <div className="form-row">
        <div className="field grow">
          <label htmlFor={`${id}-email`}>Alert email <span className="muted">(optional)</span></label>
          <input
            id={`${id}-email`} type="email" inputMode="email" placeholder="name@company.com" value={email}
            autoComplete="email" spellCheck={false}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={`${id}-email-${fieldErrors.email ? "err" : "hint"}`}
            onChange={e => { setEmail(e.target.value); setMail(null); if (fieldErrors.email) setFieldErrors(f => ({ ...f, email: undefined })); }}
          />
          {fieldErrors.email
            ? <span id={`${id}-email-err`} className="field-error">{fieldErrors.email}</span>
            : <span id={`${id}-email-hint`} className="muted small">Must be a Google mailbox: @gmail.com, or a school/company address that uses Google (e.g. .edu.my). Alerts go to exactly this address after the number of failed checks in a row set below.</span>}
        </div>
        <button type="button" className="test-btn" onClick={runTestEmail} disabled={mailBusy || busy !== null}>
          {mailBusy ? "Sending\u2026" : "Send test email"}
        </button>
      </div>
      {mail && (
        <div className={mail.ok ? "test-result ok" : "test-result bad"} role={mail.ok ? "status" : "alert"}>
          {mail.text}
          {mail.setup && (
            <div><button type="button" className="setup-btn" onClick={openEmailSettings}>Set up email sending</button></div>
          )}
        </div>
      )}

      <div className="form-row">
        <label className="field" htmlFor={`${id}-amount`}>Check every
          <span className="interval">
            <input
              id={`${id}-amount`} type="number" min={1} step="any" value={amount}
              aria-invalid={fieldErrors.interval ? true : undefined}
              aria-describedby={fieldErrors.interval ? `${id}-int-err` : undefined}
              onChange={e => { setAmount(e.target.value); if (fieldErrors.interval) setFieldErrors(f => ({ ...f, interval: undefined })); }}
            />
            <select aria-label="Interval unit" value={unit} onChange={e => setUnit(Number(e.target.value))}>
              {UNITS.map(u => <option key={u.s} value={u.s}>{u.label}</option>)}
            </select>
          </span>
          {fieldErrors.interval && <span id={`${id}-int-err`} className="field-error">{fieldErrors.interval}</span>}
        </label>
        <label className="field" htmlFor={`${id}-threshold`}>Alert after
          <span className="interval">
            <input
              id={`${id}-threshold`} type="number" min={1} max={MAX_ALERT_THRESHOLD} step={1} value={threshold}
              aria-invalid={fieldErrors.threshold ? true : undefined}
              aria-describedby={`${id}-threshold-${fieldErrors.threshold ? "err" : "hint"}`}
              onChange={e => { setThreshold(e.target.value); if (fieldErrors.threshold) setFieldErrors(f => ({ ...f, threshold: undefined })); }}
            />
            <span className="muted small">failed checks in a row</span>
          </span>
          {fieldErrors.threshold
            ? <span id={`${id}-threshold-err`} className="field-error">{fieldErrors.threshold}</span>
            : <span id={`${id}-threshold-hint`} className="muted small">Default 3. Use 1 to be alerted on the first failure.</span>}
        </label>
        <div className="form-actions">
          {onCancel && <button type="button" className="ghost" onClick={onCancel} disabled={busy === "save"}>Cancel</button>}
          <button type="submit" disabled={busy !== null}>{busy === "save" ? "Saving…" : submitLabel}</button>
        </div>
      </div>

      {formError && <p className="error" role="alert">{formError}</p>}
    </form>
  );
}
