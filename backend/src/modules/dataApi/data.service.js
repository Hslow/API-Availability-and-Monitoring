const db = require('../../config/db');
const { openAlertEmail } = require('../settings/alertEmailCrypto');

// endpoints with latest check
async function getEndpointsWithStatus() {
  const [rows] = await db.execute(`
    SELECT e.endpoint_id, e.url, e.http_method, e.check_interval, e.enabled,
           e.alert_threshold, e.alert_email, e.created_at, e.updated_at,
           c.status_code, c.response_time, c.classification, c.timestamp AS last_checked_at
    FROM endpoints e
    LEFT JOIN (
      SELECT c1.endpoint_id, c1.status_code, c1.response_time, c1.classification, c1.timestamp
      FROM checks c1
      INNER JOIN (
        SELECT endpoint_id, MAX(timestamp) AS max_ts FROM checks GROUP BY endpoint_id
      ) latest ON c1.endpoint_id = latest.endpoint_id AND c1.timestamp = latest.max_ts
    ) c ON c.endpoint_id = e.endpoint_id
    ORDER BY e.endpoint_id ASC
  `);
  // decrypt alert email
  return rows.map((r) => ({ ...r, alert_email: openAlertEmail(r.alert_email, r.endpoint_id) }));
}

module.exports = { getEndpointsWithStatus };
