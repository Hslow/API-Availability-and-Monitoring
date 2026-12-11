const db = require('../../config/db');
const { sendAlertEmail, sendRecoveryEmail } = require('./mailer');
const { describeSmtpError } = require('./smtp');
const { formatDate } = require('../metrics/metrics.service');
const logger = require('../../utils/logger');
const { maskEmail } = require('../../utils/maskEmail');
const env = require('../../config/env');

// Section 4.5.1 (Component 5): in-memory per-endpoint state - consecutiveFailureCount,
// alertDeduplicationFlag, lastAlertTime. Kept in memory per the "In-Memory State Pattern"
// (Section 4.5.3), not persisted, since it is derivable from the checks/alerts history on
// restart and only needs to survive for the life of the process between checks.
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

// Debugging/logic-flaw pass finding: the comment above `state` claims this in-memory data
// "is derivable from the checks/alerts history on restart" - but nothing ever actually did
// that derivation. On a real restart, this Map starts empty for every endpoint, regardless
// of whether an alert was open (unresolved) for it at shutdown. Concretely, two things go
// wrong for any endpoint that was mid-outage across a restart:
//   1. If it had already recovered while the process was down, the first successful check
//      after restart sees `s.alertSent === false` (fresh state) and never calls
//      resolveOpenAlert - so the alerts row from before the restart stays `resolved=FALSE`
//      forever, even though the endpoint is back up. Verified by seeding an open alert row,
//      restarting state (a fresh Map), then feeding one successful check through
//      evaluateResult: the row was never updated.
//   2. If it's still down, `s.consecutiveFailures` also resets to 0, so the SAME ongoing
//      outage can trigger a second, duplicate alert (row + email) once alert_threshold is
//      re-reached post-restart, even though the first alert for that outage is still open.
// Rebuilding state from the latest unresolved alert per endpoint at startup (called from
// scheduler.initializeScheduler, before any checks run) fixes both: resolveOpenAlert will
// fire correctly on the next recovery, and consecutiveFailures continues from where the
// stored alert left off instead of from zero.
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

// Use Case 3 (Section 4.3.3.3): the core failure-detection / deduplication / recovery logic
async function evaluateResult(endpoint, classification, checkTimestamp) {
  const s = getState(endpoint.endpoint_id);
  const failed = classification === '4xx' || classification === '5xx' || classification === 'timeout';

  if (!failed) {
    // Main flow step 5: on success, counter resets and dedup flag clears
    if (s.alertSent) {
      await resolveOpenAlert(endpoint.endpoint_id, checkTimestamp);
      // The recipient got a "failing" email for this outage, so tell them it is over too.
      // Only sent when an alert was actually raised, so short blips below the threshold
      // stay silent. A send failure is logged and never blocks resolving the alert.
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
    // NFR14 fix: alert_email is now optional per endpoint (endpoint.validation.js), so
    // there may be no per-endpoint recipient. Fall back to an operator-configured default;
    // if neither exists, this is the same as the existing "email sending fails" alt flow
    // below - the alert is still detected, deduplicated, and stored, just not delivered -
    // except it's an expected configuration state here, not a transport failure, so it's
    // logged at 'warn' rather than 'error' and doesn't even attempt a send.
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
        // Alt flow: "If email sending fails, alert record is still stored ... notification
        // is not delivered." We log rather than implement a retry queue, which is outside
        // the documented scope (Section 1.6.4 excludes advanced retry/notification routing).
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

// Not explicitly scripted step-by-step in the Use Case 3 flow, but required to give the
// alerts.resolved / resolved_at columns (Section 4.6.3.3) an actual value: when the endpoint
// recovers after an alerted outage, the most recent open alert for it is marked resolved.
async function resolveOpenAlert(endpointId, resolvedAt) {
  await db.execute(
    `UPDATE alerts SET resolved = TRUE, resolved_at = ?
     WHERE endpoint_id = ? AND resolved = FALSE
     ORDER BY timestamp DESC LIMIT 1`,
    [formatDate(resolvedAt), endpointId]
  );
}

// GET /api/alerts - part of FR17 (Read-Only Data API)
//
// Documentation/requirements-compliance pass finding: this had no way to filter by
// resolved status or page past the first `limit` rows, even though Query 4.6.7.4 in the
// thesis's own database design section ("Count Unresolved Alerts": SELECT COUNT(*) FROM
// alerts WHERE resolved = false) treats filtering by resolved as an expected access
// pattern, and idx_alerts_resolved exists specifically to make that filter cheap. Added
// `resolved` (accepts true/false/1/0) and `offset` so a caller can actually use both.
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
  return null; // unrecognised value - ignore the filter rather than guess
}

module.exports = {
  evaluateResult,
  getAlertHistory,
  resetState,
  rebuildStateFromOpenAlerts,
  _getInternalState: getState, // exposed for unit tests only
};
