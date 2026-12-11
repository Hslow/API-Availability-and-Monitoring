import { describe, expect, it } from "vitest";
import { ago, fmtMs, inSeconds } from "./format";

describe("format", () => {
  it("ago", () => {
    expect(ago(1000)).toBe("just now"); expect(ago(12_000)).toBe("12 s ago"); expect(ago(180_000)).toBe("3 min ago");
    expect(ago(7_200_000)).toBe("2 h ago"); expect(ago(3 * 86_400_000)).toBe("3 d ago"); expect(ago(-5000)).toBe("just now");
  });
  it("inSeconds rounds up and never shows negatives", () => {
    expect(inSeconds(18_200)).toBe("19 s"); expect(inSeconds(-4000)).toBe("0 s");
  });
  it("fmtMs", () => {
    expect(fmtMs(null)).toBe("\u2014"); expect(fmtMs(42)).toBe("42 ms"); expect(fmtMs(1507)).toBe("1.5 s"); expect(fmtMs(12_000)).toBe("12 s");
  });
});
