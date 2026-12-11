const app = require('./app');
const env = require('./config/env');
const scheduler = require('./modules/healthcheck/scheduler');
const pool = require('./config/db');
const logger = require('./utils/logger');
const emailSettings = require('./modules/settings/emailSettings.service');
const secretBox = require('./modules/settings/secretBox');
const { encryptExistingAlertEmails } = require('./modules/settings/alertEmailCrypto');
const emailLog = require('./modules/alerting/emailLog.service');

const PLACEHOLDER_VALUES = new Set(['change_me', 'change_me_root', 'root', '', 'password', 'admin', '123456', 'monitor', 'secret']);
// Hardening: a bounded grace period for in-flight work (open HTTP responses, the current
// health-check tick) to finish before forcing the process down, so a stuck connection
// can't prevent Docker's `stop` from ever completing.
const SHUTDOWN_TIMEOUT_MS = 10000;

// OWASP API8 (Security Misconfiguration / CWE-798 use of default credentials): refuse to
// boot in production with a blank or clearly-placeholder database password, and warn
// (without blocking) in development, where a blank local password is common and fine.
function checkCredentials() {
  const dbPlaceholder = PLACEHOLDER_VALUES.has(env.db.password);
  if (dbPlaceholder) {
    const message = `DB_PASSWORD is blank or a placeholder value ("${env.db.password || '(empty)'}"). Set a real password before deploying.`;
    if (env.nodeEnv === 'production') {
      throw new Error(message);
    }
    logger.warn(message);
  }
}

// Hardening: fail fast with a clear, actionable message if MySQL isn't reachable at boot,
// instead of listening successfully on the HTTP port and only surfacing a cryptic mysql2
// error on the first request or scheduled health check. In the Docker Compose deployment
// this rarely triggers (the backend's `depends_on: condition: service_healthy` already
// waits for MySQL), but running the backend directly (`npm start`) against a misconfigured
// or not-yet-running database has no equivalent guard without this.
async function checkDatabaseConnection() {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    throw new Error(
      `Cannot reach MySQL at ${env.db.host}:${env.db.port} as user "${env.db.user}" (${err.code || err.message}). ` +
        'Check DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME and that MySQL is running and accepting connections.'
    );
  }
}

let httpServer;
let shuttingDown = false;

// Hardening: on SIGTERM/SIGINT (Docker stop, Ctrl+C) or a fatal unexpected error, stop
// taking new work and release resources in order - scheduler first (so no new health
// checks start), then the HTTP server (finish in-flight requests, refuse new ones), then
// the DB pool - rather than the process dying mid-write with connections left open.
async function gracefulShutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    logger.error(`Graceful shutdown did not complete within ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit.`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    scheduler.stopScheduler();
    if (httpServer) {
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
    logger.info('Shutdown complete.');
    clearTimeout(forceExitTimer);
    process.exit(exitCode);
  } catch (err) {
    logger.error('Error during shutdown:', err);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

// Hardening: the health-check scheduler runs its own async work outside any HTTP request
// lifecycle (NFR4: a single failed check must not prevent future checks), so a rejected
// promise there wouldn't be caught by Express's error handling at all. Without these,
// Node's default behaviour on an unhandled rejection is to crash the process - taking
// every other endpoint's monitoring down with it over one bad promise.
function registerProcessHandlers() {
  ['SIGTERM', 'SIGINT'].forEach((signal) => {
    process.on(signal, () => gracefulShutdown(signal, 0));
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection:', reason);
    gracefulShutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception:', err);
    gracefulShutdown('uncaughtException', 1);
  });
}

async function start() {
  checkCredentials();
  await checkDatabaseConnection();
  secretBox.setLogger((msg) => logger.warn(msg));
  // Encryption at rest: encrypt any alert email still stored in plain text (older installs).
  try {
    await encryptExistingAlertEmails(pool);
  } catch (err) {
    logger.error(`Could not encrypt stored alert email addresses: ${err.message}`);
  }
  // Email sender saved from the dashboard + the encrypted email log. Not fatal: monitoring
  // works without email.
  try {
    await emailSettings.init();
    await emailLog.init();
  } catch (err) {
    logger.error(`Could not load email settings (alert emails may not send): ${err.message}`);
  }
  registerProcessHandlers();
  await scheduler.initializeScheduler();
  const onListening = () => {
    logger.info(`API monitoring backend listening on ${env.host || 'all interfaces'}:${env.port}`);
  };
  httpServer = env.host ? app.listen(env.port, env.host, onListening) : app.listen(env.port, onListening);
  return httpServer;
}

// Only auto-start when run directly (`node src/server.js` / the Dockerfile's CMD), not
// when required by tests - otherwise importing this module for testing would immediately
// try to bind a real port and connect to a real database.
/* istanbul ignore next */
if (require.main === module) {
  start().catch((err) => {
    logger.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = {
  start,
  checkCredentials,
  checkDatabaseConnection,
  gracefulShutdown,
  registerProcessHandlers,
};
