import { describe, expect, it } from "vitest";
import { formatInterval, timeAgo } from "./format";

describe("formatInterval", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatInterval(30)).toBe("30s");
    expect(formatInterval(300)).toBe("5 min");
    expect(formatInterval(3600)).toBe("1 h");
    expect(formatInterval(5400)).toBe("1.5 h");
  });
});
describe("timeAgo", () => {
  const now = 1_000_000_000;
  it("scales its unit", () => {
    expect(timeAgo(now - 20_000, now)).toBe("20s ago");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe("2 d ago");
  });
  it("never goes negative if the server clock is slightly ahead", () => {
    expect(timeAgo(now + 5000, now)).toBe("0s ago");
  });
});
