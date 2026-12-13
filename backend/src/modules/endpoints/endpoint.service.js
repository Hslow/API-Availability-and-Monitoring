const db = require('../../config/db');
// alert email encryption
const { sealAlertEmail, openAlertEmail } = require('../settings/alertEmailCrypto');

// duplicate URL error
class DuplicateUrlError extends Error {}

// updatable columns
const UPDATABLE_COLUMNS = new Set([
  'url',
  'http_method',
  'check_interval',
  'custom_headers',
  'enabled',
  'alert_threshold',
  'alert_email',
]);

async function createEndpoint(data) {
  let result;
  try {
    [result] = await db.execute(
      `INSERT INTO endpoints (url, http_method, check_interval, custom_headers, enabled, alert_threshold, alert_email)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        data.url,
        data.http_method,
        data.check_interval,
        data.custom_headers ?? null,
        data.enabled ?? true,
        data.alert_threshold ?? 3,
        sealAlertEmail(data.alert_email ?? null),
      ]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new DuplicateUrlError('An endpoint with this URL is already registered');
    }
    throw err;
  }
  return getEndpointById(result.insertId);
}

async function getAllEndpoints() {
  const [rows] = await db.execute('SELECT * FROM endpoints ORDER BY endpoint_id ASC');
  return rows.map(deserialize);
}

async function getEndpointById(id) {
  const [rows] = await db.execute('SELECT * FROM endpoints WHERE endpoint_id = ?', [id]);
  return rows[0] ? deserialize(rows[0]) : null;
}

// enabled endpoints
async function getEnabledEndpoints() {
  const [rows] = await db.execute('SELECT * FROM endpoints WHERE enabled = TRUE');
  return rows.map(deserialize);
}

async function updateEndpoint(id, data) {
  const fields = Object.keys(data).filter((f) => UPDATABLE_COLUMNS.has(f));
  if (fields.length === 0) return getEndpointById(id);
  const setClause = fields.map((f) => `${f} = ?`).join(', ');
  const values = fields.map((f) => (f === 'alert_email' ? sealAlertEmail(data[f]) : data[f]));
  try {
    // update endpoint
    await db.execute(`UPDATE endpoints SET ${setClause} WHERE endpoint_id = ?`, [...values, id]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new DuplicateUrlError('An endpoint with this URL is already registered');
    }
    throw err;
  }
  return getEndpointById(id);
}

async function countEndpoints() {
  const [rows] = await db.execute('SELECT COUNT(*) AS count FROM endpoints');
  return rows[0].count;
}

async function deleteEndpoint(id) {
  const [result] = await db.execute('DELETE FROM endpoints WHERE endpoint_id = ?', [id]);
  return result.affectedRows > 0;
}

// duplicate URL check
async function urlExists(url, excludeId = null) {
  const query = excludeId
    ? 'SELECT endpoint_id FROM endpoints WHERE url = ? AND endpoint_id != ?'
    : 'SELECT endpoint_id FROM endpoints WHERE url = ?';
  const params = excludeId ? [url, excludeId] : [url];
  const [rows] = await db.execute(query, params);
  return rows.length > 0;
}

function deserialize(row) {
  return {
    ...row,
    custom_headers: row.custom_headers ? JSON.parse(row.custom_headers) : null,
    enabled: Boolean(row.enabled),
    alert_email: openAlertEmail(row.alert_email, row.endpoint_id),
  };
}

module.exports = {
  createEndpoint,
  getAllEndpoints,
  getEndpointById,
  getEnabledEndpoints,
  updateEndpoint,
  deleteEndpoint,
  urlExists,
  countEndpoints,
  DuplicateUrlError,
};
