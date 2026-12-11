// User-visible times (alert emails, logs) follow this device's own time zone instead of UTC.
// Storage stays UTC (see config/db.js); this is display only. In Docker, set the TZ
// environment variable (e.g. TZ=Asia/Kuala_Lumpur) since containers default to UTC.
const fmt = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', timeZoneName: 'shortOffset',
});

/** "2026-12-06 18:13:05 GMT+8" in local time. Returns the input unchanged if it isn't a date. */
function formatLocalTime(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
}

module.exports = { formatLocalTime };
