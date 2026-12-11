// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StatusBoard } from "./StatusBoard";
import { chk, ep, resetIds } from "../testUtils";
import { indexChecks } from "../utils/metrics";

afterEach(cleanup);
beforeEach(resetIds);
const now = Date.now();

describe("StatusBoard (FR2, NFR4)", () => {
  it("shows a text label for each status, not colour alone", () => {
    const idx = indexChecks([chk(1, now - 1000, true), chk(2, now - 1000, false)]);
    render(<StatusBoard endpoints={[ep(1, { name: "Users API" }), ep(2)]} byEndpoint={idx} window="24h" />);
    expect(screen.getByText("UP")).toBeTruthy();
    expect(screen.getByText("DOWN")).toBeTruthy();
    expect(screen.getByText("Users API")).toBeTruthy();
  });

  it("tells you HOW a down endpoint failed (timeout / 5xx / 4xx)", () => {
    const idx = indexChecks([chk(1, now - 1000, false, 10_000, "timeout")]);
    render(<StatusBoard endpoints={[ep(1)]} byEndpoint={idx} window="24h" />);
    expect(screen.getByText("timeout")).toBeTruthy();
  });

  it("shows PAUSED for a disabled endpoint instead of a misleading UP/DOWN", () => {
    const idx = indexChecks([chk(1, now - 1000, true)]);
    render(<StatusBoard endpoints={[ep(1, { enabled: false })]} byEndpoint={idx} window="24h" />);
    expect(screen.getByText("PAUSED")).toBeTruthy();
    expect(screen.queryByText("UP")).toBeNull();
  });

  it("shows NO DATA for an endpoint that has not been checked yet", () => {
    render(<StatusBoard endpoints={[ep(1)]} byEndpoint={new Map()} window="24h" />);
    expect(screen.getByText("NO DATA")).toBeTruthy();
    expect(screen.getByText(/waiting for first check/i)).toBeTruthy();
  });

  it("falls back to the endpoint's own latest check when no history is loaded", () => {
    const lastCheck = { timestamp: new Date(now - 5000).toISOString(), ts: now - 5000, statusCode: 200, responseTimeMs: 90, classification: "success" as const, isUp: true };
    render(<StatusBoard endpoints={[ep(1, { lastCheck })]} byEndpoint={new Map()} window="24h" />);
    expect(screen.getByText("UP")).toBeTruthy();
  });

  it("warns when the backend has stopped producing checks for an endpoint", () => {
    const old = now - 3 * 3_600_000;   // 3 h ago, endpoint interval is 5 min
    const idx = indexChecks([chk(1, old, true)]);
    render(<StatusBoard endpoints={[ep(1)]} byEndpoint={idx} window="24h" />);
    expect(screen.getByText(/No check received/i)).toBeTruthy();
  });

  it("shows a first-run 'Add your first endpoint' state with the form when there are no endpoints", () => {
    render(<StatusBoard endpoints={[]} byEndpoint={new Map()} window="24h" />);
    expect(screen.getByRole("heading", { name: /Add your first endpoint/i })).toBeTruthy();
    expect(screen.getByLabelText("URL")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test now" })).toBeTruthy();
  });

  it("does not claim there are no endpoints when the list simply failed to load", () => {
    render(<StatusBoard endpoints={[]} byEndpoint={new Map()} window="24h" loadError="HTTP 503" />);
    expect(screen.queryByText(/Add your first endpoint/i)).toBeNull();
    expect(screen.getByText(/Couldn't load your endpoints/i)).toBeTruthy();
  });
});
