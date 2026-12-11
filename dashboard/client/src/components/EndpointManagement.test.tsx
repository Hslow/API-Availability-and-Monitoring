// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusBoard } from "./StatusBoard";
import { EndpointForm } from "./EndpointForm";
import { ep, resetIds } from "../testUtils";

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let reply: (c: Call) => Response | Promise<Response>;

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  resetIds();
  calls = [];
  reply = () => json(200, {});
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return reply(c);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("EndpointForm: Test now", () => {
  it("flags a URL without a scheme next to the field and sends nothing", async () => {
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("URL", "api.example.com/health");
    click("Test now");
    await flush();
    expect(screen.getByText(/Include the scheme/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("checks the URL once through the backend and shows the result", async () => {
    reply = () => json(200, { status_code: 200, response_time: 87, payload_size: 2048, classification: "success", error: null });
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("URL", "https://api.example.com/health");
    fireEvent.change(screen.getByLabelText("Method"), { target: { value: "POST" } });
    click("Test now");
    await flush();
    expect(calls).toEqual([{ url: "/api/endpoints/test", method: "POST", body: { url: "https://api.example.com/health", http_method: "POST" } }]);
    expect(screen.getByText(/Reachable/)).toBeTruthy();
    expect(screen.getByText(/87 ms/)).toBeTruthy();
    expect(screen.getByText(/2\.0 KB/)).toBeTruthy();
  });

  it("explains a failed test and marks the result as out of date when the URL changes", async () => {
    reply = () => json(200, { status_code: null, response_time: 3, payload_size: 0, classification: "timeout", error: "Connection refused - nothing is listening at that address and port" });
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("URL", "http://example.test:9");
    click("Test now");
    await flush();
    expect(screen.getByText("✖ No response")).toBeTruthy();
    expect(screen.getByText(/Connection refused/)).toBeTruthy();
    type("URL", "http://example.test:10");
    expect(screen.queryByText(/Connection refused/)).toBeNull();
    expect(screen.getByText(/changed since the last test/)).toBeTruthy();
  });

  it("shows the SSRF guard's refusal as a readable message", async () => {
    reply = () => json(400, { error: true, message: "Target resolves to a private address" });
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("URL", "http://10.0.0.5/");
    click("Test now");
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/won't call internal addresses/);
  });
});

describe("EndpointForm: saving", () => {
  it("validates the interval and converts units to seconds", async () => {
    const onSubmit = vi.fn(async () => {});
    render(<EndpointForm submitLabel="Add" onSubmit={onSubmit} />);
    type("URL", "https://api.example.com");
    type("Check every", "10");
    fireEvent.change(screen.getByLabelText("Interval unit"), { target: { value: "1" } });
    click("Add");
    await flush();
    expect(screen.getByText(/shortest interval is 30 seconds/)).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Interval unit"), { target: { value: "60" } });
    click("Add");
    await flush();
    expect(onSubmit).toHaveBeenCalledWith({ url: "https://api.example.com", method: "GET", intervalSeconds: 600, alertEmail: "", alertThreshold: 3 });
  });

  it("shows the backend's error in plain words and keeps the form filled in", async () => {
    const onSubmit = vi.fn(async () => { throw new Error("This URL is already being monitored. Edit the existing card instead."); });
    render(<EndpointForm submitLabel="Add" onSubmit={onSubmit} />);
    type("URL", "https://api.example.com");
    click("Add");
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/already being monitored/);
    expect((screen.getByLabelText("URL") as HTMLInputElement).value).toBe("https://api.example.com");
  });
});

describe("Alert email", () => {
  it("saves exactly the address entered with a new endpoint", async () => {
    reply = () => json(201, { endpoint_id: 1 });
    render(<StatusBoard endpoints={[]} byEndpoint={new Map()} window="24h" />);
    type("URL", "https://api.example.com/health");
    type("Alert email (optional)", "  ops@company.test ");
    click("Start monitoring");
    await flush();
    expect(calls[0].body).toEqual({ url: "https://api.example.com/health", http_method: "GET", check_interval: 60, alert_email: "ops@company.test", alert_threshold: 3 });
  });

  it("flags an invalid address next to the field and does not save", async () => {
    render(<StatusBoard endpoints={[]} byEndpoint={new Map()} window="24h" />);
    type("URL", "https://api.example.com/health");
    type("Alert email (optional)", "ops@company");
    click("Start monitoring");
    await flush();
    expect(screen.getByText(/Enter a valid email address/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("pre-fills, changes and clears the address when editing", async () => {
    render(<StatusBoard endpoints={[ep(4, { alertEmail: "old@company.test" })]} byEndpoint={new Map()} window="24h" />);
    expect(screen.getByText("old@company.test")).toBeTruthy();
    click("Edit");
    expect((screen.getByLabelText("Alert email (optional)") as HTMLInputElement).value).toBe("old@company.test");
    type("Alert email (optional)", "");
    click("Save changes");
    await flush();
    expect((calls[0].body as Record<string, unknown>).alert_email).toBeNull();
  });

  it("sends a test email to exactly that address and confirms it", async () => {
    reply = () => json(200, { sent: true, to: "me@company.test" });
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("URL", "https://api.example.com/x");
    type("Alert email (optional)", "me@company.test");
    click("Send test email");
    await flush();
    expect(calls).toEqual([{ url: "/api/endpoints/test-email", method: "POST", body: { alert_email: "me@company.test", url: "https://api.example.com/x" } }]);
    expect(screen.getByText(/Test email sent to me@company.test/)).toBeTruthy();
  });

  it("shows the server's explanation when email is not set up", async () => {
    reply = () => json(503, { error: true, code: "SMTP_NOT_CONFIGURED", message: "Email sending is not set up on the server: SMTP_HOST is not set." });
    render(<EndpointForm submitLabel="Add" onSubmit={vi.fn()} />);
    type("Alert email (optional)", "me@company.test");
    click("Send test email");
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/Email sending is not set up/);
  });
});

describe("StatusBoard: managing endpoints", () => {
  it("adds an endpoint from the first-run state and refreshes", async () => {
    const onChanged = vi.fn(async () => {});
    reply = () => json(201, { endpoint_id: 1 });
    render(<StatusBoard endpoints={[]} byEndpoint={new Map()} window="24h" onChanged={onChanged} />);
    type("URL", "https://api.example.com/health");
    click("Start monitoring");
    await flush();
    expect(calls).toEqual([{ url: "/api/endpoints", method: "POST", body: { url: "https://api.example.com/health", http_method: "GET", check_interval: 60, alert_email: null, alert_threshold: 3 } }]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("asks before deleting, and Cancel keeps the endpoint", () => {
    render(<StatusBoard endpoints={[ep(7)]} byEndpoint={new Map()} window="24h" />);
    click("Delete");
    expect(screen.getByText(/Delete this endpoint\?/)).toBeTruthy();
    click("Cancel");
    expect(screen.queryByText(/Delete this endpoint\?/)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("deletes after confirmation", async () => {
    const onChanged = vi.fn(async () => {});
    reply = () => json(204, null);
    render(<StatusBoard endpoints={[ep(7)]} byEndpoint={new Map()} window="24h" onChanged={onChanged} />);
    click("Delete");
    expect(calls).toHaveLength(0);
    click("Delete");          // the confirm button replaces the card actions
    await flush();
    expect(calls).toEqual([{ url: "/api/endpoints/7", method: "DELETE", body: undefined }]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("pauses an active endpoint and resumes a paused one", async () => {
    render(<StatusBoard endpoints={[ep(1), ep(2, { enabled: false })]} byEndpoint={new Map()} window="24h" />);
    click("Pause");
    click("Resume");
    await flush();
    expect(calls).toEqual([
      { url: "/api/endpoints/1", method: "PUT", body: { enabled: false } },
      { url: "/api/endpoints/2", method: "PUT", body: { enabled: true } },
    ]);
  });

  it("edits an endpoint with its current values pre-filled", async () => {
    const onChanged = vi.fn(async () => {});
    render(<StatusBoard endpoints={[ep(3, { url: "https://x.test/old", intervalSeconds: 300 })]} byEndpoint={new Map()} window="24h" onChanged={onChanged} />);
    click("Edit");
    expect((screen.getByLabelText("URL") as HTMLInputElement).value).toBe("https://x.test/old");
    expect((screen.getByLabelText("Check every") as HTMLInputElement).value).toBe("5");
    type("URL", "https://x.test/new");
    click("Save changes");
    await flush();
    expect(calls).toEqual([{ url: "/api/endpoints/3", method: "PUT", body: { url: "https://x.test/new", http_method: "GET", check_interval: 300, alert_email: null, alert_threshold: 3 } }]);
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("shows a readable error on the card when the backend can't be reached", async () => {
    reply = () => { throw new TypeError("Failed to fetch"); };
    render(<StatusBoard endpoints={[ep(1)]} byEndpoint={new Map()} window="24h" />);
    click("Pause");
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/Could not reach the backend to pause monitoring/);
  });
});

describe("Alert threshold (report Section 1.5.3 / 4.7.4.4)", () => {
  it("defaults to 3, rejects values outside 1-100, and sends a changed value", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<EndpointForm submitLabel="Add" onSubmit={onSubmit} />);
    expect((screen.getByLabelText(/^Alert after/) as HTMLInputElement).value).toBe("3");
    type("URL", "https://api.example.com");
    fireEvent.change(screen.getByLabelText(/^Alert after/), { target: { value: "0" } });
    click("Add");
    await flush();
    expect(screen.getByText(/whole number from 1 to 100/)).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^Alert after/), { target: { value: "5" } });
    click("Add");
    await flush();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ alertThreshold: 5 }));
  });
});
