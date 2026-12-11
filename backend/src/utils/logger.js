// NFR8: minimal structured logging so non-obvious runtime behaviour (skipped checks,
// scheduler activity, email failures) is observable without extra tooling.
const { formatLocalTime } = require('./time');

// This device's local time, so log lines match the clock on the wall.
function ts() {
  return formatLocalTime(new Date());
}

module.exports = {
  info: (...args) => console.log(`[${ts()}] [INFO]`, ...args),
  warn: (...args) => console.warn(`[${ts()}] [WARN]`, ...args),
  error: (...args) => console.error(`[${ts()}] [ERROR]`, ...args),
};
