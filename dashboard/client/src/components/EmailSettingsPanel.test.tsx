// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailSettingsPanel } from "./EmailSettingsPanel";
import { EndpointForm } from "./EndpointForm";
import { OPEN_EMAIL_SETTINGS_EVENT, type EmailSettingsStatus } from "../api/emailSettings";

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let reply: (c: Call) => Response;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const notSetUp: EmailSettingsStatus = { configured: false, sender: null, source: null, updatedAt: null, problem: "No Gmail account is set up to send alerts yet." };

let logRows: unknown[] = [];

beforeEach(() => {
  calls = [];
  logRows = [];
  reply = () => json(200, {});
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    // The panel loads "Recent emails" when it opens; answered here, kept out of `calls`.
    if (url.startsWith("/api/settings/email/log")) return json(200, logRows);
    const c = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return reply(c);
  }));
});

describe("Recent emails", () => {
  it("lists what was sent and why something failed", async () => {
    logRows = [
      { email_id: 2, created_at: "2026-12-01T10:05:00Z", kind: "test", endpoint_id: null, status: "failed", recipient: "boss@company.com", sender: "me@gmail.com", subject: "[API Monitor] Test email", error: '"company.com" is not a Google mailbox.' },
      { email_id: 1, created_at: "2026-12-01T10:00:00Z", kind: "alert", endpoint_id: 3, status: "sent", recipient: "student01@school.edu.my", sender: "me@gmail.com", subject: "[API Monitor] Alert: https://x.test/ is failing", error: null },
    ];
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={vi.fn()} />);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(screen.getByText("student01@school.edu.my")).toBeTruthy();
    expect(screen.getByText("✔ Sent")).toBeTruthy();
    expect(screen.getByText("✖ Failed")).toBeTruthy();
    expect(screen.getByText(/is not a Google mailbox/)).toBeTruthy();
  });

  it("says so when nothing has been sent yet", async () => {
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={vi.fn()} />);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(screen.getByText(/No emails sent yet/)).toBeTruthy();
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("EmailSettingsPanel", () => {
  it("explains the state and how to get an App password", () => {
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Email settings" })).toBeTruthy();
    expect(screen.getByText(/Alert emails can't be sent yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "App passwords" }).getAttribute("href")).toBe("https://myaccount.google.com/apppasswords");
    expect((screen.getByLabelText("App password") as HTMLInputElement).type).toBe("password");
  });

  it("catches a normal password before anything is sent", async () => {
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={vi.fn()} />);
    type("Gmail address", "me@gmail.com");
    type("App password", "MyNormalPassword1!");
    fireEvent.click(screen.getByRole("button", { name: "Save & check sign-in" }));
    await flush();
    expect(screen.getByText(/An App password is 16 letters.*normal Gmail password won't work/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("saves, confirms the Gmail sign-in, and clears the password from the page", async () => {
    const onChanged = vi.fn();
    reply = () => json(200, { configured: true, sender: "me@gmail.com", source: "dashboard", updated_at: null, problem: null, verified: true });
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={onChanged} />);
    type("Gmail address", "me@gmail.com");
    type("App password", "abcd efgh ijkl mnop");
    fireEvent.click(screen.getByRole("button", { name: "Save & check sign-in" }));
    await flush();
    expect(calls).toEqual([{ url: "/api/settings/email", method: "PUT", body: { gmail_address: "me@gmail.com", app_password: "abcd efgh ijkl mnop" } }]);
    expect(screen.getByText(/Signed in to Gmail successfully/)).toBeTruthy();
    expect((screen.getByLabelText("App password") as HTMLInputElement).value).toBe("");
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ configured: true, sender: "me@gmail.com" }));
  });

  it("shows Gmail's rejection in plain words", async () => {
    reply = () => json(400, { error: true, code: "GMAIL_SIGN_IN_REJECTED", message: "Gmail rejected the sign-in for me@gmail.com. The App password may be wrong." });
    render(<EmailSettingsPanel status={notSetUp} onClose={vi.fn()} onChanged={vi.fn()} />);
    type("Gmail address", "me@gmail.com");
    type("App password", "abcdefghijklmnop");
    fireEvent.click(screen.getByRole("button", { name: "Save & check sign-in" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/Gmail rejected the sign-in/);
  });

  it("asks before removing a saved account", async () => {
    reply = () => json(200, { configured: false, sender: null, source: null, problem: null });
    const saved: EmailSettingsStatus = { configured: true, sender: "me@gmail.com", source: "dashboard", updatedAt: null, problem: null };
    render(<EmailSettingsPanel status={saved} onClose={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove saved account" }));
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await flush();
    expect(calls).toEqual([{ url: "/api/settings/email", method: "DELETE", body: undefined }]);
  });
});

describe("Send test email when sending isn't set up", () => {
  it("offers a 'Set up email sending' button that opens Email settings", async () => {
    reply = () => json(503, { error: true, code: "SMTP_NOT_CONFIGURED", message: "Alert emails can't be sent yet. No Gmail account is set up to send alerts yet." });
    const opened = vi.fn();
    globalThis.addEventListener(OPEN_EMAIL_SETTINGS_EVENT, opened);
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("Alert email (optional)", "me@gmail.com");
    fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/can't be sent yet/);
    fireEvent.click(screen.getByRole("button", { name: "Set up email sending" }));
    expect(opened).toHaveBeenCalled();
    globalThis.removeEventListener(OPEN_EMAIL_SETTINGS_EVENT, opened);
  });
});
