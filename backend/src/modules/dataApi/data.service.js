const db = require('../../config/db');
const { openAlertEmail } = require('../settings/alertEmailCrypto');

// GET /api/endpoints - joins each endpoint with its most recent check result (Use Case 4,
// Section 4.3.3.4: "Module returns endpoint list with current status").
//
// The thesis's own example (Table 4.6.7.1) uses a LEFT JOIN LATERAL, which is only
// available from MySQL 8.0.14 onward - a "MySQL 8.0 or higher" requirement (Table 3.5.1)
// could technically mean an earlier 8.0.x patch. This uses a GROUP BY + self-join instead,
// which produces the same per-row shape and works on every MySQL 8.0.x release.
//
// Debugging/logic-flaw pass finding: this comment previously called the two queries
// "equivalent," which isn't quite true - the thesis's LATERAL version has a
// `WHERE e.enabled = true` clause that this one never had, so this endpoint has always
// returned every endpoint (enabled and disabled) with its latest check, not only enabled
// ones. Kept as-is rather than added to match: a management-facing "list endpoints" API
// that couldn't show a disabled endpoint at all (only fetchable one at a time via
// GET /api/endpoints/:id) seems more like an oversight in the thesis's example than an
// intentional restriction, and the rest of this codebase (getAllEndpoints in
// endpoint.service.js) already treats "list" as "all, including disabled" everywhere else.
// Flagging the discrepancy explicitly rather than leaving a comment that overclaims
// equivalence with something it never matched, in case the intended behaviour actually was
// "enabled only" and this should be revisited.
// The LATERAL version is kept below in a comment for reference since it's the version shown
// in the thesis.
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
  // alert_email is encrypted at rest - hand the API the plain address.
  return rows.map((r) => ({ ...r, alert_email: openAlertEmail(r.alert_email, r.endpoint_id) }));
}

/* Equivalent, MySQL 8.0.14+ only (as shown in Table 4.6.7.1):
SELECT e.endpoint_id, e.url, c.status_code, c.response_time, c.timestamp
FROM endpoints e
LEFT JOIN LATERAL (
  SELECT status_code, response_time, timestamp FROM checks
  WHERE endpoint_id = e.endpoint_id ORDER BY timestamp DESC LIMIT 1
) c ON true
WHERE e.enabled = true
ORDER BY e.endpoint_id;
*/

module.exports = { getEndpointsWithStatus };
