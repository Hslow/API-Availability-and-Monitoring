/**
 * Email settings: the Gmail account that SENDS alert emails.
 * The App password goes to the backend once, over this same-origin connection; the backend checks
 * it with Gmail, stores it encrypted, and never sends it back - the page only ever sees status.
 */
import { send } from "./endpoints";

export interface EmailSettingsStatus {
  configured: boolean;
  sender: string | null;
  /** where the sending account comes from: saved in the dashboard, backend/.env, or nowhere */
  source: "dashboard" | "env" | null;
  updatedAt: string | null;
  problem: string | null;
}

function toStatus(b: Record<string, unknown>): EmailSettingsStatus {
  return {
    configured: b.configured === true,
    sender: typeof b.sender === "string" ? b.sender : null,
    source: b.source === "dashboard" || b.source === "env" ? b.source : null,
    updatedAt: typeof b.updated_at === "string" ? b.updated_at : null,
    problem: typeof b.problem === "string" ? b.problem : null,
  };
}

export async function getEmailSettings(): Promise<EmailSettingsStatus> {
  return toStatus(await send("/api/settings/email", "GET", "load the email settings"));
}

export async function saveEmailSettings(gmailAddress: string, appPassword: string): Promise<EmailSettingsStatus> {
  return toStatus(await send("/api/settings/email", "PUT", "save the email settings", {
    gmail_address: gmailAddress.trim(), app_password: appPassword,
  }));
}

export async function removeEmailSettings(): Promise<EmailSettingsStatus> {
  return toStatus(await send("/api/settings/email", "DELETE", "remove the saved Gmail account"));
}

export interface EmailLogEntry {
  id: number;
  at: string;                       // when it was attempted
  kind: "alert" | "recovery" | "test";
  endpointId: number | null;
  status: "sent" | "failed";
  recipient: string;
  sender: string | null;
  subject: string | null;
  error: string | null;
}

/** Recent emails (stored encrypted on the server, decrypted for this page), newest first. */
export async function getEmailLog(limit = 10): Promise<EmailLogEntry[]> {
  const rows = (await send(`/api/settings/email/log?limit=${limit}`, "GET", "load the email history")) as unknown;
  if (!Array.isArray(rows)) return [];
  return rows.map((r: Record<string, unknown>) => ({
    id: Number(r.email_id),
    at: String(r.created_at ?? ""),
    kind: r.kind === "alert" || r.kind === "recovery" ? r.kind : "test",
    endpointId: typeof r.endpoint_id === "number" ? r.endpoint_id : null,
    status: r.status === "sent" ? "sent" : "failed",
    recipient: String(r.recipient ?? ""),
    sender: typeof r.sender === "string" ? r.sender : null,
    subject: typeof r.subject === "string" ? r.subject : null,
    error: typeof r.error === "string" ? r.error : null,
  }));
}

/** 16 letters once spaces are removed - the shape of every Google App password. */
export const isAppPassword = (v: string) => /^[a-z]{16}$/i.test(v.replace(/\s+/g, ""));

/** Lets any part of the page (e.g. a failed "Send test email") open the Email settings panel. */
export const OPEN_EMAIL_SETTINGS_EVENT = "open-email-settings";
export const openEmailSettings = () => window.dispatchEvent(new Event(OPEN_EMAIL_SETTINGS_EVENT));
