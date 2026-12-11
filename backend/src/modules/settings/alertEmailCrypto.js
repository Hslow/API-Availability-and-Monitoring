// endpoints.alert_email is stored ENCRYPTED (secretBox, purpose "endpoints.alert_email").
// Everything above the database layer (API, scheduler, alerting) only ever sees plain addresses:
// endpoint.service.js / data.service.js seal on write and open on read.
const { seal, open, isSealed } = require('./secretBox');
const logger = require('../../utils/logger');

const PURPOSE = 'endpoints.alert_email';

/** Plain address (or null) -> value to store. */
function sealAlertEmail(email) {
  return email === null || email === undefined || email === '' ? null : seal(PURPOSE, email);
}

/**
 * Stored value -> plain address. A not-yet-migrated plain value is returned as-is (the startup
 * migration encrypts it); one that can't be decrypted (key lost / value tampered) becomes null
 * so the endpoint keeps working, just without email alerts.
 */
function openAlertEmail(stored, endpointId) {
  if (stored === null || stored === undefined || stored === '') return null;
  if (!isSealed(stored)) return stored;
  try {
    return open(PURPOSE, stored);
  } catch (err) {
    logger.warn(`Alert email for endpoint ${endpointId ?? '?'} could not be decrypted (${err.message}); set it again in the dashboard.`);
    return null;
  }
}

/** Startup: widen the column for ciphertext and encrypt any address still stored in plain text. */
async function encryptExistingAlertEmails(db) {
  const [cols] = await db.execute(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'endpoints' AND COLUMN_NAME = 'alert_email'`
  );
  if (cols[0] && Number(cols[0].len) < 1024) {
    // A 254-character address is ~390 characters once encrypted; the original column was 255.
    await db.execute('ALTER TABLE endpoints MODIFY alert_email VARCHAR(1024) NULL');
  }
  const [rows] = await db.execute('SELECT endpoint_id, alert_email FROM endpoints WHERE alert_email IS NOT NULL');
  let migrated = 0;
  for (const row of rows) {
    if (isSealed(row.alert_email)) continue;
    await db.execute('UPDATE endpoints SET alert_email = ? WHERE endpoint_id = ?', [sealAlertEmail(row.alert_email), row.endpoint_id]);
    migrated += 1;
  }
  if (migrated) logger.info(`Encrypted ${migrated} alert email address(es) that were stored in plain text`);
  return migrated;
}

module.exports = { sealAlertEmail, openAlertEmail, encryptExistingAlertEmails, PURPOSE };
