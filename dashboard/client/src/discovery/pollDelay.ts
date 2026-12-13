import type { StatusView } from "./types";

// next poll delay
export function nextPollDelay(s: StatusView | null): number {
  if (!s) return 5000;
  if (s.scanning || s.nextScanAt === null) return 2000;
  const untilNext = s.nextScanAt - s.now;
  const ceiling = s.intervalSeconds * 1000 + 5000;
  return Math.min(ceiling, Math.max(2000, untilNext + 1500));
}
