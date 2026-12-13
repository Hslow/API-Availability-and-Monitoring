const db = require('../../config/db');

// save check result
async function recordCheck({ endpoint_id, status_code, response_time, payload_size, classification, timestamp }) {
  const [result] = await db.execute(
    `INSERT INTO checks (endpoint_id, timestamp, status_code, response_time, payload_size, classification)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [endpoint_id, formatDate(timestamp), status_code, response_time, payload_size, classification]
  );
  return result.insertId;
}

// check history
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
  // pagination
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
  // format date in UTC
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { recordCheck, getChecks, getLatestCheckForEndpoint, formatDate };
