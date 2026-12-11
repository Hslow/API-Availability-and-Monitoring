// A record of every email the system tried to send (alerts and test emails): when, to whom,
// from which account, the subject, and whether it was sent or why it failed.
//
// Personal data is ENCRYPTED at rest (secretBox, one key per field): recipient, sender, subject
// (it contains the endpoint URL) and the error text (mail servers often quote the address).
// Only the time, kind, status and endpoint id are plain, so the log can be filtered and pruned
// without decrypting anything. The message body is not stored at all (data minimisation).
// Records older than EMAIL_LOG_RETENTION_DAYS (default 90) are deleted automatically.
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { seal, open, isSealed } = require('../settings/secretBox');

const db = () => require('../../config/db');
const FIELDS = ['recipient', 'sender', 'subject', 'error'];
const purpose = (field) => `email_log.${field}`;
const STATUSES = new Set(['sent', 'failed']);
let pruneTimer = null;

async function ensureTable() {
  await db().execute(`
    CREATE TABLE IF NOT EXISTS email_log (
      email_id     BIGINT AUTO_INCREMENT PRIMARY KEY,
      created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      kind         VARCHAR(10) NOT NULL,
      endpoint_id  INT NULL,
      status       VARCHAR(10) NOT NULL,
      recipient    TEXT NOT NULL,
      sender       TEXT NULL,
      subject      TEXT NULL,
      error        TEXT NULL,
      KEY idx_email_log_created (created_at),
      KEY idx_email_log_endpoint (endpoint_id, created_at)
    )`);
}

/**
 * Records one email attempt. Never throws: a logging problem must not stop an alert.
 * @param {{kind:'alert'|'recovery'|'test', endpointId?:number|null, status:'sent'|'failed', recipient:string, sender?:string|null, subject?:string|null, error?:string|null}} entry
 */
async function record(entry) {
  try {
    const enc = (field, v) => (v === null || v === undefined || v === '' ? null : seal(purpose(field), v));
    await db().execute(
      `INSERT INTO email_log (kind, endpoint_id, status, recipient, sender, subject, error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.kind,
        entry.endpointId ?? null,
        STATUSES.has(entry.status) ? entry.status : 'failed',
        enc('recipient', entry.recipient || '(none)'),
        enc('sender', entry.sender),
        enc('subject', entry.subject),
        enc('error', entry.error ? String(entry.error).slice(0, 2000) : null),
      ]
    );
  } catch (err) {
    logger.warn(`Could not record email in the email log: ${err.message}`);
  }
}

function decryptRow(row) {
  const out = { email_id: row.email_id, created_at: row.created_at, kind: row.kind, endpoint_id: row.endpoint_id, status: row.status };
  for (const f of FIELDS) {
    const v = row[f];
    if (v === null || v === undefined) { out[f] = null; continue; }
    try { out[f] = isSealed(v) ? open(purpose(f), v) : v; } catch { out[f] = '(unreadable: encryption key changed)'; }
  }
  return out;
}

/** Newest first. Decrypted for the dashboard. */
async function list({ limit = 50, offset = 0, endpoint_id } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const where = endpoint_id ? 'WHERE endpoint_id = ?' : '';
  const params = endpoint_id ? [Number(endpoint_id)] : [];
  const [rows] = await db().execute(
    `SELECT email_id, created_at, kind, endpoint_id, status, recipient, sender, subject, error
     FROM email_log ${where} ORDER BY created_at DESC, email_id DESC LIMIT ${safeLimit} OFFSET ${safeOffset}`,
    params
  );
  return rows.map(decryptRow);
}

async function prune() {
  const days = env.emailLogRetentionDays;
  if (!(days > 0)) return 0;
  const [res] = await db().execute('DELETE FROM email_log WHERE created_at < (NOW() - INTERVAL ? DAY)', [days]);
  if (res.affectedRows) logger.info(`Email log: removed ${res.affectedRows} record(s) older than ${days} days`);
  return res.affectedRows || 0;
}

async function init() {
  await ensureTable();
  await prune();
  if (!pruneTimer) {
    pruneTimer = setInterval(() => prune().catch((e) => logger.warn(`Email log prune failed: ${e.message}`)), 24 * 3600 * 1000);
    pruneTimer.unref();
  }
}

module.exports = { init, record, list, prune, _decryptRow: decryptRow };
