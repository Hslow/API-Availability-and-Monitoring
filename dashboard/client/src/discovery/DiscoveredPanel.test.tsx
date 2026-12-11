// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscoveredPanel } from "./DiscoveredPanel";
import { endpoint, NOW, service, status } from "./testData";
import { localKey } from "./urls";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base = (over: Partial<Parameters<typeof DiscoveredPanel>[0]> = {}) => ({
  status: status({ services: [service({ port: 3000, endpoints: [endpoint({ path: "/health" })] })] }),
  receivedAt: NOW, now: NOW, error: null, monitored: new Set<string>(),
  scanNow: async () => null, onRegistered: () => {}, ...over,
});

describe("DiscoveredPanel", () => {
  it("shows the service and a Monitor permanently button", () => {
    render(<DiscoveredPanel {...base()} />);
    expect(screen.getByText("localhost:3000")).toBeTruthy();
    expect(screen.getByText("Monitor permanently")).toBeTruthy();
  });

  it("shows Monitored instead of the button for an endpoint already stored", () => {
    const monitored = new Set([localKey("http://127.0.0.1:3000/health")!]);
    render(<DiscoveredPanel {...base({ monitored })} />);
    expect(screen.queryByText("Monitor permanently")).toBeNull();
    expect(screen.getByText(/Monitored/)).toBeTruthy();
  });

  it("POSTs the literal loopback URL with the chosen interval, then refreshes", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ endpoint_id: 7 }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const onRegistered = vi.fn();
    render(<DiscoveredPanel {...base({ onRegistered })} />);
    fireEvent.click(screen.getByText("Monitor permanently"));
    await waitFor(() => expect(onRegistered).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/endpoints");
    expect(JSON.parse(init.body as string)).toEqual({ url: "http://127.0.0.1:3000/health", http_method: "GET", check_interval: 60 });
    expect(screen.getByRole("status").textContent).toMatch(/Now monitoring/);
  });

  it("treats a 409 duplicate as already monitored, not as an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: true, message: "dup" }), { status: 409 })));
    render(<DiscoveredPanel {...base()} />);
    fireEvent.click(screen.getByText("Monitor permanently"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/already being monitored/));
  });

  it("explains how to fix a blocked-loopback rejection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: true, message: "Target address 127.0.0.1 is in a private/reserved range and cannot be monitored" }), { status: 400 })));
    render(<DiscoveredPanel {...base()} />);
    fireEvent.click(screen.getByText("Monitor permanently"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/ALLOW_LOOPBACK_TARGETS/));
  });

  it("tells the user what to do when nothing is running", () => {
    render(<DiscoveredPanel {...base({ status: status({ services: [] }) })} />);
    expect(screen.getByText(/No web services found yet/)).toBeTruthy();
  });

  it("keeps showing the last data and warns when discovery stops answering", () => {
    render(<DiscoveredPanel {...base({ error: "The local-discovery service is not running" })} />);
    expect(screen.getByRole("alert").textContent).toMatch(/not running/);
    expect(screen.getByText("localhost:3000")).toBeTruthy();
  });
});
