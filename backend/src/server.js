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
// shutdown timeout
const SHUTDOWN_TIMEOUT_MS = 10000;

// credential check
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

// database connection check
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

// graceful shutdown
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

// process handlers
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
  // encrypt existing alert emails
  try {
    await encryptExistingAlertEmails(pool);
  } catch (err) {
    logger.error(`Could not encrypt stored alert email addresses: ${err.message}`);
  }
  // load email settings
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

// start server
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
