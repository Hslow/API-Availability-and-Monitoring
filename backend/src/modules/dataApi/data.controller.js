const metricsService = require('../metrics/metrics.service');
const alertingService = require('../alerting/alerting.service');

// Second security/bug pass finding: Express (via the `qs` parser) turns a repeated query
// parameter - e.g. "?endpoint_id=1&endpoint_id=2", a trivial and plausible client mistake,
// not an attack - into an array, and "?start_date[x]=y" into a nested object. Neither of
// those was rejected before reaching the database layer. mysql2 does escape every array
// element safely (verified directly against a real MySQL instance: no injection is
// possible, each value is still quoted), but the resulting SQL is syntactically invalid
// ("WHERE endpoint_id = '1', '2'"), so the query throws and an unauthenticated client
// could turn one malformed-but-harmless-looking request into an unhandled 500. Rejecting
// non-scalar query values up front turns that into a clean 400 instead.
function rejectNonScalarParams(query, names) {
  for (const name of names) {
    const value = query[name];
    if (value !== undefined && typeof value === 'object') {
      return `${name} must be a single value, not a list`;
    }
  }
  return null;
}

// GET /api/checks - FR17/FR18: read-only, filterable by endpoint_id and date range
async function listChecks(req, res) {
  const paramError = rejectNonScalarParams(req.query, ['endpoint_id', 'start_date', 'end_date', 'limit', 'offset']);
  if (paramError) return res.status(400).json({ error: true, message: paramError });

  const { endpoint_id, start_date, end_date, limit, offset } = req.query;

  // Use Case 4 alt flow: "If date range is invalid (start_date > end_date), system returns
  // error response". Also catches unparseable dates (Invalid Date comparisons are always
  // false, so "2 invalid dates" previously slipped through this check silently).
  if (start_date && Number.isNaN(new Date(start_date).getTime())) {
    return res.status(400).json({ error: true, message: 'start_date is not a valid date' });
  }
  if (end_date && Number.isNaN(new Date(end_date).getTime())) {
    return res.status(400).json({ error: true, message: 'end_date is not a valid date' });
  }
  if (start_date && end_date && new Date(start_date) > new Date(end_date)) {
    return res.status(400).json({ error: true, message: 'start_date must not be after end_date' });
  }

  const checks = await metricsService.getChecks({ endpoint_id, start_date, end_date, limit, offset });
  res.json(checks);
}

// GET /api/alerts - part of FR17, alert history for the frontend
async function listAlerts(req, res) {
  const paramError = rejectNonScalarParams(req.query, ['endpoint_id', 'limit', 'offset', 'resolved']);
  if (paramError) return res.status(400).json({ error: true, message: paramError });

  const { endpoint_id, limit, offset, resolved } = req.query;
  const alerts = await alertingService.getAlertHistory({ endpoint_id, limit, offset, resolved });
  res.json(alerts);
}

module.exports = { listChecks, listAlerts };
