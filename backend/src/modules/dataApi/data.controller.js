const metricsService = require('../metrics/metrics.service');
const alertingService = require('../alerting/alerting.service');

// reject array/object params
function rejectNonScalarParams(query, names) {
  for (const name of names) {
    const value = query[name];
    if (value !== undefined && typeof value === 'object') {
      return `${name} must be a single value, not a list`;
    }
  }
  return null;
}

// GET /api/checks
async function listChecks(req, res) {
  const paramError = rejectNonScalarParams(req.query, ['endpoint_id', 'start_date', 'end_date', 'limit', 'offset']);
  if (paramError) return res.status(400).json({ error: true, message: paramError });

  const { endpoint_id, start_date, end_date, limit, offset } = req.query;

  // date validation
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

// GET /api/alerts
async function listAlerts(req, res) {
  const paramError = rejectNonScalarParams(req.query, ['endpoint_id', 'limit', 'offset', 'resolved']);
  if (paramError) return res.status(400).json({ error: true, message: paramError });

  const { endpoint_id, limit, offset, resolved } = req.query;
  const alerts = await alertingService.getAlertHistory({ endpoint_id, limit, offset, resolved });
  res.json(alerts);
}

module.exports = { listChecks, listAlerts };
