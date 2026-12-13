const db = require('../../config/db');
const { sendAlertEmail, sendRecoveryEmail } = require('./mailer');
const { describeSmtpError } = require('./smtp');
const { formatDate } = require('../metrics/metrics.service');
const logger = require('../../utils/logger');
const { maskEmail } = require('../../utils/maskEmail');
const env = require('../../config/env');

// in-memory alert state
const state = new Map();

function getState(endpointId) {
  if (!state.has(endpointId)) {
    state.set(endpointId, { consecutiveFailures: 0, alertSent: false, lastAlertTime: null });
  }
  return state.get(endpointId);
}

function resetState(endpointId) {
  state.delete(endpointId);
}

// restore state from open alerts
async function rebuildStateFromOpenAlerts(endpointIds) {
  if (!Array.isArray(endpointIds) || endpointIds.length === 0) return;
  const placeholders = endpointIds.map(() => '?').join(',');
  const [rows] = await db.execute(
    `SELECT a1.endpoint_id, a1.consecutive_failures, a1.timestamp
     FROM alerts a1
     INNER JOIN (
       SELECT endpoint_id, MAX(timestamp) AS max_ts
       FROM alerts
       WHERE resolved = FALSE AND endpoint_id IN (${placeholders})
       GROUP BY endpoint_id
     ) latest ON a1.endpoint_id = latest.endpoint_id AND a1.timestamp = latest.max_ts
     WHERE a1.resolved = FALSE`,
    endpointIds
  );
  for (const row of rows) {
    state.set(row.endpoint_id, {
      consecutiveFailures: row.consecutive_failures,
      alertSent: true,
      lastAlertTime: row.timestamp,
    });
  }
  if (rows.length > 0) {
    logger.info(`Restored in-memory alert state for ${rows.length} endpoint(s) with an open alert from before restart`);
  }
}

function classificationToReason(classification) {
  switch (classification) {
    case '4xx':
      return '4xx Client Error';
    case '5xx':
      return '5xx Server Error';
    case 'timeout':
      return 'Timeout';
    default:
      return 'Unknown';
  }
}

// evaluate check result
async function evaluateResult(endpoint, classification, checkTimestamp) {
  const s = getState(endpoint.endpoint_id);
  const failed = classification === '4xx' || classification === '5xx' || classification === 'timeout';

  if (!failed) {
    // recovery
    if (s.alertSent) {
      await resolveOpenAlert(endpoint.endpoint_id, checkTimestamp);
      // send recovery email
      await notifyRecovery(endpoint, checkTimestamp, s.lastAlertTime);
    }
    s.consecutiveFailures = 0;
    s.alertSent = false;
    s.lastAlertTime = null;
    return;
  }

  s.consecutiveFailures += 1;

  if (s.consecutiveFailures >= endpoint.alert_threshold && !s.alertSent) {
    const failureReason = classificationToReason(classification);
    // alert recipient
    const recipient = endpoint.alert_email || env.defaultAlertEmail;
    if (!recipient) {
      logger.warn(
        `No alert_email configured for endpoint ${endpoint.endpoint_id} (${endpoint.url}) and no DEFAULT_ALERT_EMAIL set - alert will be recorded but no email sent`
      );
    } else {
      try {
        await sendAlertEmail({
          to: recipient,
          endpointId: endpoint.endpoint_id,
          endpointUrl: endpoint.url,
          failureReason,
          timestamp: checkTimestamp,
          consecutiveFailures: s.consecutiveFailures,
        });
      } catch (err) {
        // log email failure
        const reason = err && err.isConfigProblem ? err.message : describeSmtpError(err);
        logger.error(`Failed to send alert email for endpoint ${endpoint.endpoint_id} to ${maskEmail(recipient)}: ${reason}`);
      }
    }
    await storeAlert(endpoint.endpoint_id, checkTimestamp, failureReason, s.consecutiveFailures);
    s.alertSent = true;
    s.lastAlertTime = checkTimestamp;
  }
}

async function notifyRecovery(endpoint, checkTimestamp, downSince) {
  const recipient = endpoint.alert_email || env.defaultAlertEmail;
  if (!recipient) {
    logger.warn(`No alert_email configured for endpoint ${endpoint.endpoint_id} (${endpoint.url}) - recovery recorded but no email sent`);
    return;
  }
  try {
    await sendRecoveryEmail({
      to: recipient,
      endpointId: endpoint.endpoint_id,
      endpointUrl: endpoint.url,
      timestamp: checkTimestamp,
      downSince,
    });
  } catch (err) {
    const reason = err && err.isConfigProblem ? err.message : describeSmtpError(err);
    logger.error(`Failed to send recovery email for endpoint ${endpoint.endpoint_id} to ${maskEmail(recipient)}: ${reason}`);
  }
}

async function storeAlert(endpointId, timestamp, reason, consecutiveFailures) {
  await db.execute(
    `INSERT INTO alerts (endpoint_id, timestamp, failure_reason, consecutive_failures, resolved)
     VALUES (?, ?, ?, ?, FALSE)`,
    [endpointId, formatDate(timestamp), reason, consecutiveFailures]
  );
}

// resolve open alert
async function resolveOpenAlert(endpointId, resolvedAt) {
  await db.execute(
    `UPDATE alerts SET resolved = TRUE, resolved_at = ?
     WHERE endpoint_id = ? AND resolved = FALSE
     ORDER BY timestamp DESC LIMIT 1`,
    [formatDate(resolvedAt), endpointId]
  );
}

// alert history
async function getAlertHistory({ endpoint_id, limit = 100, offset = 0, resolved } = {}) {
  const clauses = [];
  const params = [];
  if (endpoint_id) {
    clauses.push('endpoint_id = ?');
    params.push(endpoint_id);
  }
  if (resolved !== undefined) {
    const parsed = parseBoolean(resolved);
    if (parsed !== null) {
      clauses.push('resolved = ?');
      params.push(parsed);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 5000);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const [rows] = await db.execute(
    `SELECT alert_id, endpoint_id, timestamp, failure_reason, consecutive_failures, resolved, resolved_at
     FROM alerts ${where} ORDER BY timestamp DESC LIMIT ${safeLimit} OFFSET ${safeOffset}`,
    params
  );
  return rows;
}

function parseBoolean(value) {
  if (value === true || value === 'true' || value === '1' || value === 1) return true;
  if (value === false || value === 'false' || value === '0' || value === 0) return false;
  return null;
}

module.exports = {
  evaluateResult,
  getAlertHistory,
  resetState,
  rebuildStateFromOpenAlerts,
  _getInternalState: getState, // for tests
};
