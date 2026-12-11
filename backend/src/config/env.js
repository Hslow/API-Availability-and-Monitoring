require('dotenv').config();

function str(name, fallback) {
  return process.env[name] ?? fallback;
}

function int(name, fallback) {
  const raw = process.env[name];
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

module.exports = {
  port: int('PORT', 3000),
  // Combined product: bind address (e.g. 127.0.0.1 = this computer only). Empty = all interfaces.
  host: str('HOST', '').trim(),
  // Combined product: base URL of the local-discovery service, proxied at /discovery.
  discoveryUrl: str('DISCOVERY_URL', '').trim(),
  // Combined product: allow monitoring 127.0.0.0/8 and ::1 only (see ssrfGuard.js).
  allowLoopbackTargets: process.env.ALLOW_LOOPBACK_TARGETS === 'true',
  nodeEnv: str('NODE_ENV', 'development'),
  db: {
    host: str('DB_HOST', 'localhost'),
    port: int('DB_PORT', 3306),
    user: str('DB_USER', 'root'),
    password: str('DB_PASSWORD', ''),
    database: str('DB_NAME', 'monitoring'),
  },
  // Alert email over SMTP - GMAIL ONLY (src/modules/alerting/smtp.js). Host and port default to
  // Gmail's SMTP server; any other server is refused when sending.
  smtp: (() => {
    const host = str('SMTP_HOST', '').trim() || 'smtp.gmail.com';
    // 587 (STARTTLS) by default: many home/campus networks block 465 but allow 587.
    const port = int('SMTP_PORT', 587);
    // Unset SMTP_SECURE follows the port: 465 = TLS from the start, 587 = STARTTLS.
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
    // Google shows App passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
    const password = str('SMTP_PASSWORD', '').replace(/\s+/g, '');
    return {
      host,
      port,
      secure,
      user: str('SMTP_USER', '').trim(),
      password,
      fromEmail: str('ALERT_FROM_EMAIL', '').trim(), // empty = send as SMTP_USER
      fromName: str('ALERT_FROM_NAME', 'API Monitor'),
    };
  })(),
  // NFR14 fix: alert_email is now optional per endpoint (see endpoint.validation.js). This
  // is the fallback recipient used when an endpoint has none configured; if this is also
  // unset, alerts are still recorded but no email is sent for them.
  defaultAlertEmail: str('DEFAULT_ALERT_EMAIL', ''),
  // How long sent-email records (encrypted) are kept in the email_log table.
  emailLogRetentionDays: int('EMAIL_LOG_RETENTION_DAYS', 90),
  // NFR1: health checks must complete within the configured timeout period (default 10s)
  defaultTimeoutMs: int('DEFAULT_TIMEOUT_MS', 10000),

  // --- Security hardening (added after the OWASP API Security Top 10 audit) ---
  // OWASP API4: cap the size of a monitored endpoint's response so a huge or
  // malicious/misbehaving response body can't exhaust memory (default 10 MB).
  maxResponseBytes: int('MAX_RESPONSE_BYTES', 10 * 1024 * 1024),
  // OWASP API4: cap total registered endpoints well above the documented 100-endpoint
  // target (NFR3), so registration can't grow the scheduler's workload unboundedly.
  maxEndpoints: int('MAX_ENDPOINTS', 500),
  // OWASP API7: allow intentional monitoring of internal/private targets (opt-in only).
  allowPrivateTargets: process.env.ALLOW_PRIVATE_TARGETS === 'true',
  // OWASP API8: comma-separated list of origins allowed to call the API cross-origin.
  // Unset = CORS disabled entirely (safest default: same-origin only, e.g. a frontend
  // served from public/). Set to "*" only for local development.
  allowedOrigins: str('ALLOWED_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  // OWASP API2: optional API key requirement, off by default (matches SEC4/Section
  // 1.6.2.2: no authentication required for the initial, trusted-network deployment).
  // Set API_KEY to require an X-API-Key header on every /api/* request.
  apiKey: str('API_KEY', ''),

  // --- Dashboard integration (added when the React dashboard was attached) ---
  // Base URL of the dashboard's report-generation service, e.g. http://report-service:5000.
  // When set, POST /reports/pdf and /reports/csv are passed through to it so the dashboard
  // (served from public/) can use one origin for everything. Unset = feature off, and the
  // backend behaves exactly as before.
  reportServiceUrl: str('REPORT_SERVICE_URL', '').trim(),
  // Helmet's default Content-Security-Policy includes `upgrade-insecure-requests`, which makes
  // a browser rewrite every asset request on the page to https://. That is harmless on
  // localhost but blanks the dashboard when it is opened over plain HTTP on a LAN address
  // (the trusted-network deployment in SEC4). Off by default; set to "true" only when this
  // backend is actually served over HTTPS (e.g. behind a TLS-terminating proxy).
  enableHttpsUpgrade: process.env.ENABLE_HTTPS_UPGRADE === 'true',
};
