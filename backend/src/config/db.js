const mysql = require('mysql2/promise');
const env = require('./env');
const logger = require('../utils/logger');

// Connection pool - all queries use parameterised placeholders (NFR10: SQL injection prevention)
const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  // Integration bug fix: every DATETIME this backend writes is UTC (see formatDate() in
  // metrics.service.js, which stores date.toISOString() with the 'T'/'Z' stripped), but
  // mysql2 defaults to timezone 'local' when READING a DATETIME back into a JS Date. On a
  // machine whose own timezone isn't UTC (e.g. a Windows laptop in Malaysia, UTC+8) that
  // reads 10:13 UTC as 10:13 local and the API returns it 8 hours early. Docker containers
  // default to UTC, which is why this never showed up there. Telling mysql2 the column
  // values are UTC makes the API correct no matter where the process runs.
  timezone: 'Z',
});

// Same reason, for TIMESTAMP columns (endpoints.created_at/updated_at): MySQL formats those
// in the *session* time zone, which defaults to the database server's OS zone. Pin every
// pooled connection to UTC so TIMESTAMP and DATETIME columns agree with each other.
pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+00:00'", (err) => {
    if (err) logger.error('Could not set session time_zone to UTC:', err.message);
  });
});

// Hardening: an EventEmitter that emits 'error' with zero listeners throws, which would
// crash the whole process on a fatal pool-level error (e.g. PROTOCOL_CONNECTION_LOST if
// MySQL restarts or the network blips). NFR4/NFR6 (Health Check Resilience / Error
// Recovery) require the system to keep running through transient failures, so this must
// be logged, not left to throw. mysql2's pool recovers affected connections on its own;
// this listener only ensures a fatal event is visible instead of silently killing the process.
pool.on('error', (err) => {
  logger.error('Database pool error:', err);
});

module.exports = pool;
