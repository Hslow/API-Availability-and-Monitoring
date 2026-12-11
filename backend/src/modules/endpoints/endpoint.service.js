const db = require('../../config/db');
// alert_email is encrypted at rest; this file is the only place that reads/writes the column.
const { sealAlertEmail, openAlertEmail } = require('../settings/alertEmailCrypto');

// Documentation/requirements-compliance pass finding: register()'s urlExists() pre-check
// and this INSERT are two separate round trips, not one atomic operation - two POST
// /api/endpoints requests for the same URL landing close enough together can both pass
// the pre-check (neither has inserted yet) and both reach this INSERT. The UNIQUE
// constraint on endpoints.url correctly stops the second one at the database level, but
// until now that surfaced as mysql2's raw ER_DUP_ENTRY error, which errorHandler.js has no
// special case for and therefore returns as a generic 500 - not the documented 409 the
// same request would get outside the race window (Use Case 1 alt flow: "If database
// insertion fails, the system returns an error response" - a raw 500 for what's actually
// a clean, anticipated conflict isn't the clear/actionable error NFR13 asks for). Verified
// live: two concurrent inserts for the same URL reproduce mysql2's
// `{ code: 'ER_DUP_ENTRY', errno: 1062 }` on the loser. Catching it here and translating
// it to the same DuplicateUrlError the controller already has a 409 path for closes the
// race without needing a heavier transaction/locking scheme for what's a rare, harmless-
// to-retry edge case.
class DuplicateUrlError extends Error {}

// Fixed set of columns validateEndpointInput can ever produce. Defence in depth for
// updateEndpoint's dynamic "SET col = ?" builder below: even if a future change fed it
// unvalidated keys, this allowlist stops anything outside this set from ever reaching
// raw SQL string interpolation (OWASP-adjacent: SQL injection via identifier injection).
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

// NFR6: used at startup to resume all scheduled health checks automatically after restart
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
    // Same race as createEndpoint above: PUT /api/endpoints/:id also pre-checks urlExists()
    // before this UPDATE when the url field is being changed, and the same window exists.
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

// Enforces the UNIQUE url constraint (Table 4.6.3.1) at the application level too, so the
// caller gets a clear 409 instead of a raw database constraint-violation error.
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
