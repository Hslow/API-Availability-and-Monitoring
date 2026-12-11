/**
 * Endpoint management calls: add, edit, pause/resume, delete, and "Test now".
 * (Reads stay in backend.ts / useMonitoringData.ts.)
 *
 * Every failure is turned into an ApiError whose message is written for a person, not a
 * developer: the backend's validation details are kept, but HTTP codes and jargon are
 * translated into what actually went wrong and what to do about it.
 */
import type { Classification } from "../types";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof METHODS)[number];

/** Backend rule (endpoint.validation.js): 30 s .. 24 h. */
export const MIN_INTERVAL_S = 30;
export const MAX_INTERVAL_S = 86_400;

/** Backend rule (endpoint.validation.js): alert after 1..100 consecutive failed checks, default 3
 *  (report Section 1.5.3 / 4.7.4.4). */
export const DEFAULT_ALERT_THRESHOLD = 3;
export const MAX_ALERT_THRESHOLD = 100;

export interface EndpointInput {
  url: string;
  method: HttpMethod;
  intervalSeconds: number;
  /** Where failure alerts are emailed. Empty = no address of its own. */
  alertEmail: string;
  /** How many failed checks in a row raise an alert. */
  alertThreshold: number;
}

export interface TestResult {
  statusCode: number | null;
  responseTimeMs: number;
  payloadBytes: number;
  classification: Classification;
  /** Why no HTTP response came back (refused, DNS, timeout...), or null. */
  error: string | null;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number | null = null, public readonly code: string | null = null) { super(message); }
}

/* ------------------------------------------------------------ error translation */

/** Rewrites the backend's field-level validation messages into plain language. */
function friendlyDetail(d: string): string {
  if (/^url must be/i.test(d)) return "Enter a full web address starting with http:// or https://";
  if (/^http_method must be/i.test(d)) return `Choose one of the methods ${METHODS.join(", ")}`;
  if (/^check_interval must be/i.test(d)) return "Check interval must be between 30 seconds and 24 hours";
  if (/^alert_email must be/i.test(d)) return "Enter a valid email address for alerts, like name@company.com";
  if (/^alert_threshold must be/i.test(d)) return `Alert after must be a whole number from 1 to ${MAX_ALERT_THRESHOLD}`;
  return d;
}

const USER_FACING_CODES = new Set([
  "SMTP_NOT_CONFIGURED", "SMTP_FAILED",                       // sending account (SMTP in backend/.env)
  "ALERT_EMAIL_NOT_GOOGLE", "ALERT_EMAIL_CHECK_UNAVAILABLE",  // recipient must be Gmail / Google Workspace
  // Email settings (the Gmail account that sends alerts)
  "INVALID_SENDER", "INVALID_APP_PASSWORD", "SENDER_NOT_GOOGLE", "GMAIL_SIGN_IN_REJECTED",
  "GMAIL_UNREACHABLE", "SERVER_NOT_GMAIL", "CHECK_UNAVAILABLE",
]);

/** Builds the message a person sees for a failed request. Exported for tests. */
export function describeFailure(status: number, body: Record<string, unknown>, action: string): string {
  const msg = typeof body.message === "string" ? body.message : "";
  const details = Array.isArray(body.details) ? body.details.filter((d): d is string => typeof d === "string") : [];
  // These backend messages are already written for a person - show them as they are.
  if (msg && typeof body.code === "string" && USER_FACING_CODES.has(body.code)) return msg;
  if (status === 400 && details.length) return details.map(friendlyDetail).join(". ") + ".";
  if (status === 400 && /private|reserved|internal|loopback/i.test(msg)) {
    return `${msg}. For security the monitor won't call internal addresses. To monitor services on this computer, ` +
      "start the backend with ALLOW_LOOPBACK_TARGETS=true (npm start does this for you).";
  }
  if (status === 409) return "This URL is already being monitored. Edit the existing card instead.";
  if (status === 404) {
    // The backend's own "no such endpoint" answer is JSON ({ error: true, message: "Endpoint not found" }).
    // A bare 404 with no JSON body means the ROUTE doesn't exist: the running backend is older
    // than this dashboard (e.g. started before an update and never restarted).
    if (body.error === true && /not found/i.test(msg)) {
      return "This endpoint no longer exists. It may have been deleted elsewhere. The list will refresh.";
    }
    return `The backend doesn't support this yet, so it couldn't ${action}. It is probably still running an older version. Restart it (stop it, then run npm start) and try again.`;
  }
  if (status === 401) return "The backend requires an API key. Set API_KEY for the dashboard (see the README).";
  if (status === 429) return msg || "Too many requests. Wait a moment and try again.";
  if (status >= 500) return `The backend hit an error while trying to ${action}. Try again; if it keeps happening, check the backend logs.`;
  return msg || `Could not ${action} (HTTP ${status}).`;
}

export async function send(path: string, method: string, action: string, body?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(`Could not reach the backend to ${action}. Check that it is running and try again.`);
  }
  let json: Record<string, unknown> = {};
  if (res.status !== 204) {
    try { json = (await res.json()) as Record<string, unknown>; } catch { /* not JSON */ }
  }
  if (!res.ok) throw new ApiError(describeFailure(res.status, json, action), res.status, typeof json.code === "string" ? json.code : null);
  return json;
}

const toBody = (i: EndpointInput) => ({
  url: i.url.trim(), http_method: i.method, check_interval: i.intervalSeconds,
  alert_email: i.alertEmail.trim() || null,     // null clears a previously saved address
  alert_threshold: i.alertThreshold,
});

/* ------------------------------------------------------------------ operations */

export async function createEndpoint(input: EndpointInput): Promise<void> {
  await send("/api/endpoints", "POST", "add the endpoint", toBody(input));
}

export async function updateEndpoint(id: number, input: EndpointInput): Promise<void> {
  await send(`/api/endpoints/${id}`, "PUT", "save your changes", toBody(input));
}

export async function setEndpointEnabled(id: number, enabled: boolean): Promise<void> {
  await send(`/api/endpoints/${id}`, "PUT", enabled ? "resume monitoring" : "pause monitoring", { enabled });
}

export async function deleteEndpoint(id: number): Promise<void> {
  try {
    await send(`/api/endpoints/${id}`, "DELETE", "delete the endpoint");
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return;   // already gone: same end result
    throw e;
  }
}

export async function testEndpoint(url: string, method: HttpMethod): Promise<TestResult> {
  const b = await send("/api/endpoints/test", "POST", "test the URL", { url: url.trim(), http_method: method });
  return {
    statusCode: typeof b.status_code === "number" ? b.status_code : null,
    responseTimeMs: typeof b.response_time === "number" ? b.response_time : 0,
    payloadBytes: typeof b.payload_size === "number" ? b.payload_size : 0,
    classification: (typeof b.classification === "string" ? b.classification : "timeout") as Classification,
    error: typeof b.error === "string" ? b.error : null,
  };
}

/** Sends one real email to exactly `email`, to confirm alerts will arrive there. */
export async function sendTestEmail(email: string, url?: string): Promise<{ to: string }> {
  const b = await send("/api/endpoints/test-email", "POST", "send the test email", { alert_email: email.trim(), url: url?.trim() || undefined });
  return { to: typeof b.to === "string" ? b.to : email.trim() };
}

/* ----------------------------------------------------------- client-side checks */

export interface FieldErrors { url?: string; interval?: string; email?: string; threshold?: string }

/**
 * Standard email address format - the same rules the backend applies (endpoint.validation.js):
 * WHATWG HTML e-mail syntax, RFC 5321 lengths (local <= 64, total <= 254), no leading/trailing/
 * double dots, a dotted domain with an alphabetic top-level domain. Any domain works
 * (gmail.com, student.uni.edu.my ...). Whether the mailbox is GOOGLE-hosted can only be
 * checked by the backend (it needs a DNS lookup), so that happens on Save / Send test email.
 */
const EMAIL_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function isEmail(value: string): boolean {
  const v = value.trim();
  if (v.length > 254) return false;
  const at = v.lastIndexOf("@");
  if (at < 1) return false;
  const local = v.slice(0, at);
  const labels = v.slice(at + 1).split(".");
  if (local.length > 64 || !EMAIL_LOCAL.test(local)) return false;
  if (labels.length < 2 || !labels.every(l => DNS_LABEL.test(l))) return false;
  return /^[A-Za-z]{2,63}$/.test(labels[labels.length - 1]);
}

/** Same rules as the backend, checked before sending so mistakes show up next to the field. */
export function validateInput(url: string, intervalSeconds: number, alertEmail = "", alertThreshold = DEFAULT_ALERT_THRESHOLD): FieldErrors {
  const errors: FieldErrors = {};
  const u = url.trim();
  if (!u) errors.url = "Enter the URL to monitor.";
  else {
    let parsed: URL | null = null;
    try { parsed = new URL(u); } catch { /* invalid */ }
    if (!parsed) errors.url = /^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? "That doesn't look like a valid URL." : "Include the scheme, e.g. https://api.example.com/health";
    else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") errors.url = "Only http:// and https:// URLs can be monitored.";
  }
  if (!Number.isFinite(intervalSeconds) || !Number.isInteger(intervalSeconds)) errors.interval = "Enter a whole number.";
  else if (intervalSeconds < MIN_INTERVAL_S) errors.interval = "The shortest interval is 30 seconds.";
  else if (intervalSeconds > MAX_INTERVAL_S) errors.interval = "The longest interval is 24 hours.";
  if (alertEmail.trim() && !isEmail(alertEmail)) errors.email = "Enter a valid email address, like name@company.com";
  if (!Number.isInteger(alertThreshold) || alertThreshold < 1 || alertThreshold > MAX_ALERT_THRESHOLD) {
    errors.threshold = `Enter a whole number from 1 to ${MAX_ALERT_THRESHOLD}.`;
  }
  return errors;
}
