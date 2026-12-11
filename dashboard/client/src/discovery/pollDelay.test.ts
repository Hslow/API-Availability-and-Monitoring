import { describe, expect, it } from "vitest";
import { nextPollDelay } from "./pollDelay";
import { NOW, status } from "./testData";

describe("nextPollDelay (aims just after the monitor's next 30 s cycle)", () => {
  it("before the first response: try again in 5 s", () => expect(nextPollDelay(null)).toBe(5000));
  it("20 s until the next cycle -> ask 1.5 s after it starts", () => {
    expect(nextPollDelay(status({ nextScanAt: NOW + 20_000 }))).toBe(21_500);
  });
  it("while the monitor is checking, look again soon", () => {
    expect(nextPollDelay(status({ scanning: true }))).toBe(2000);
  });
  it("before any cycle has been scheduled, look again soon", () => {
    expect(nextPollDelay(status({ nextScanAt: null }))).toBe(2000);
  });
  it("never busy-polls: at least 2 s even if the next cycle is overdue", () => {
    expect(nextPollDelay(status({ nextScanAt: NOW - 5000 }))).toBe(2000);
    expect(nextPollDelay(status({ nextScanAt: NOW }))).toBe(2000);
  });
  it("never waits longer than one interval + 5 s, even if the schedule looks far away", () => {
    expect(nextPollDelay(status({ nextScanAt: NOW + 10 * 60_000 }))).toBe(35_000);
  });
  it("uses only the monitor's clock: a wrong PC clock changes nothing", () => {
    const real = Date.now;
    Date.now = () => 12345;
    try { expect(nextPollDelay(status({ nextScanAt: NOW + 20_000 }))).toBe(21_500); } finally { Date.now = real; }
  });
});
