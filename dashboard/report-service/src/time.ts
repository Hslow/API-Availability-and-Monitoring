/**
 * Report times follow the user's device time zone. The dashboard sends its browser's zone
 * (payload.timeZone); without a valid one, the zone of the machine running this service is used.
 * The data itself stays UTC; this is display only.
 */

/** Returns the zone if Intl recognises it, otherwise undefined (= this machine's own zone). */
export function safeTimeZone(tz: unknown): string | undefined {
  if (typeof tz !== "string" || tz === "") return undefined;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** "2026-12-06 18:13:05 GMT+8" in the given zone. Returns the input unchanged if it isn't a date. */
export function formatDeviceTime(value: string | number | Date, timeZone?: string): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: safeTimeZone(timeZone),
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23", timeZoneName: "shortOffset",
    }).formatToParts(d).map(x => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
}
