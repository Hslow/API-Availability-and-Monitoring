// The Gmail account that SENDS alert emails, set from the dashboard (Email settings) instead
// of by editing backend/.env. Stored in the `settings` table as ONE encrypted value holding
// both the Gmail address and the App password (secretBox, purpose "settings.email.sender") -
// neither appears in the database in plain text. A sender saved here takes precedence over
// SMTP_USER / SMTP_PASSWORD in .env; removing it falls back to .env again. Host/port/TLS always
// stay Gmail's (env.smtp).
//
// The current value is kept in memory so the mailer can read it synchronously; it is loaded
// at startup (init) and refreshed whenever it is saved or removed.
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { maskEmail } = require('../../utils/maskEmail');
const { seal, open, isSealed, decrypt: legacyDecrypt } = require('./secretBox');

const KEY = 'email.sender';
const PURPOSE = 'settings.email.sender';
let saved = null;          // { user, password, updatedAt } | null
let loadProblem = null;    // set when a saved sender exists but can't be decrypted

// Required lazily so modules that only read the effective config don't open a DB pool.
const db = () => require('../../config/db');

async function ensureTable() {
  // Created here too (not only in db/init.sql), because init.sql only runs on a brand-new
  // database volume - existing installations would otherwise never get this table.
  await db().execute(`
    CREATE TABLE IF NOT EXISTS settings (
      setting_key   VARCHAR(100) PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
}

async function write(user, password) {
  await db().execute(
    `INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [KEY, seal(PURPOSE, JSON.stringify({ user, password }))]
  );
}

async function load() {
  const [rows] = await db().execute('SELECT setting_value, updated_at FROM settings WHERE setting_key = ?', [KEY]);
  saved = null;
  loadProblem = null;
  if (!rows[0]) return;
  const stored = rows[0].setting_value;
  try {
    let value;
    let legacy = false;
    if (isSealed(stored)) {
      value = JSON.parse(open(PURPOSE, stored));
    } else {
      // Older format: {"user": "<plain address>", "password": "v1:..."} - read it, then upgrade.
      const v = JSON.parse(stored);
      value = { user: v.user, password: legacyDecrypt(v.password) };
      legacy = true;
    }
    saved = { user: value.user, password: value.password, updatedAt: rows[0].updated_at };
    if (legacy) {
      await write(saved.user, saved.password);
      logger.info('Upgraded the saved email sender to the fully encrypted format');
    }
  } catch (err) {
    // e.g. the key file was deleted, or the database was copied to another machine.
    loadProblem = 'The saved Gmail account could not be read on this server (the encryption key changed). Enter it again in Email settings.';
    logger.warn(`Saved email sender could not be decrypted: ${err.message}`);
  }
}

async function init() {
  await ensureTable();
  await load();
  if (saved) logger.info(`Alert emails will be sent from ${maskEmail(saved.user)} (set in the dashboard)`);
}

async function save(user, password) {
  await write(user, password);
  await load();
  logger.info(`Email sender changed to ${maskEmail(user)} from the dashboard`); // never log the password
}

async function clear() {
  await db().execute('DELETE FROM settings WHERE setting_key = ?', [KEY]);
  saved = null;
  loadProblem = null;
  logger.info('Email sender saved in the dashboard was removed; falling back to backend/.env');
}

/** The SMTP config actually used for sending: Gmail host/port from .env + the sender account. */
function effectiveSmtp() {
  if (saved) return { ...env.smtp, user: saved.user, password: saved.password, source: 'dashboard', updatedAt: saved.updatedAt };
  return { ...env.smtp, source: env.smtp.user ? 'env' : null, updatedAt: null };
}

module.exports = { init, save, clear, effectiveSmtp, getLoadProblem: () => loadProblem, PURPOSE, _setForTests: (v) => { saved = v; } };
