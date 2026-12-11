const db = require('../../config/db');

// FR12/FR13: persist collected metrics with classification
async function recordCheck({ endpoint_id, status_code, response_time, payload_size, classification, timestamp }) {
  const [result] = await db.execute(
    `INSERT INTO checks (endpoint_id, timestamp, status_code, response_time, payload_size, classification)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [endpoint_id, formatDate(timestamp), status_code, response_time, payload_size, classification]
  );
  return result.insertId;
}

// GET /api/checks - FR17 (Read-Only Data API), FR18 (Query Filtering)
//
// Documentation/requirements-compliance pass finding: the checks table is documented
// (Section 4.6.3.2) to grow to ~10.5 million rows/year at the 100-endpoint target, but this
// only ever supported a `limit` capped at 5000 with no way to move past the most recent
// page - there was no way to actually page through a year of history, only ever see the
// newest slice of it. Added `offset` (also a validated, inlined integer, same reasoning as
// safeLimit below - never raw user input) so a client can page through results instead of
// being stuck with the first 5000 rows forever.
async function getChecks({ endpoint_id, start_date, end_date, limit = 500, offset = 0 } = {}) {
  const clauses = [];
  const params = [];
  if (endpoint_id) {
    clauses.push('endpoint_id = ?');
    params.push(endpoint_id);
  }
  if (start_date) {
    clauses.push('timestamp >= ?');
    params.push(start_date);
  }
  if (end_date) {
    clauses.push('timestamp <= ?');
    params.push(end_date);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  // LIMIT/OFFSET are inlined as validated integers rather than placeholders: some mysql2
  // versions reject LIMIT/OFFSET as prepared-statement parameters in execute(). Both are
  // always bounded integers, never raw user input, so this stays injection-safe.
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 500, 1), 5000);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const [rows] = await db.execute(
    `SELECT check_id, endpoint_id, timestamp, status_code, response_time, payload_size, classification
     FROM checks ${where} ORDER BY timestamp DESC LIMIT ${safeLimit} OFFSET ${safeOffset}`,
    params
  );
  return rows;
}

async function getLatestCheckForEndpoint(endpoint_id) {
  const [rows] = await db.execute(
    `SELECT status_code, response_time, payload_size, classification, timestamp
     FROM checks WHERE endpoint_id = ? ORDER BY timestamp DESC LIMIT 1`,
    [endpoint_id]
  );
  return rows[0] || null;
}

function formatDate(d) {
  const date = d instanceof Date ? d : new Date(d);
  // MySQL DATETIME has no timezone; store in UTC (Section 4.6.3.1: created_at/updated_at
  // are UTC, and the checks/alerts timestamps follow the same convention).
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { recordCheck, getChecks, getLatestCheckForEndpoint, formatDate };
