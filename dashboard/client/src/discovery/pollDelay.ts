import type { StatusView } from "./types";

/**
 * When to ask the monitor again. The monitor checks everything every `intervalSeconds` (30 s by
 * default, the same refresh rate as the earlier system). Instead of a blind 30-second timer
 * (which can show data up to 30 s stale), the page aims just AFTER the monitor's next cycle, so
 * what you see is at most a couple of seconds old. Only the monitor's own clock is used, so a
 * wrong clock on your PC cannot skew it.
 */
export function nextPollDelay(s: StatusView | null): number {
  if (!s) return 5000;
  if (s.scanning || s.nextScanAt === null) return 2000;
  const untilNext = s.nextScanAt - s.now;
  const ceiling = s.intervalSeconds * 1000 + 5000;
  return Math.min(ceiling, Math.max(2000, untilNext + 1500));
}
