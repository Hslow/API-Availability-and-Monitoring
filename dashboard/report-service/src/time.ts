// time helpers

// validate time zone
export function safeTimeZone(tz: unknown): string | undefined {
  if (typeof tz !== "string" || tz === "") return undefined;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

// format time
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
