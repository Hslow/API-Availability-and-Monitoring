// alert email encryption
const { seal, open, isSealed } = require('./secretBox');
const logger = require('../../utils/logger');

const PURPOSE = 'endpoints.alert_email';

// encrypt email
function sealAlertEmail(email) {
  return email === null || email === undefined || email === '' ? null : seal(PURPOSE, email);
}

// decrypt email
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

// encrypt existing emails
async function encryptExistingAlertEmails(db) {
  const [cols] = await db.execute(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'endpoints' AND COLUMN_NAME = 'alert_email'`
  );
  if (cols[0] && Number(cols[0].len) < 1024) {
    // widen column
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
