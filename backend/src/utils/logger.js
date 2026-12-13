// logger
const { formatLocalTime } = require('./time');

// local timestamp
function ts() {
  return formatLocalTime(new Date());
}

module.exports = {
  info: (...args) => console.log(`[${ts()}] [INFO]`, ...args),
  warn: (...args) => console.warn(`[${ts()}] [WARN]`, ...args),
  error: (...args) => console.error(`[${ts()}] [ERROR]`, ...args),
};
