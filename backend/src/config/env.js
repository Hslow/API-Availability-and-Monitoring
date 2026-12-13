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
  // server bind address
  host: str('HOST', '').trim(),
  // discovery service URL
  discoveryUrl: str('DISCOVERY_URL', '').trim(),
  // allow loopback targets
  allowLoopbackTargets: process.env.ALLOW_LOOPBACK_TARGETS === 'true',
  nodeEnv: str('NODE_ENV', 'development'),
  db: {
    host: str('DB_HOST', 'localhost'),
    port: int('DB_PORT', 3306),
    user: str('DB_USER', 'root'),
    password: str('DB_PASSWORD', ''),
    database: str('DB_NAME', 'monitoring'),
  },
  // SMTP settings
  smtp: (() => {
    const host = str('SMTP_HOST', '').trim() || 'smtp.gmail.com';
    const port = int('SMTP_PORT', 587);
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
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
  // default alert email
  defaultAlertEmail: str('DEFAULT_ALERT_EMAIL', ''),
  // email log retention
  emailLogRetentionDays: int('EMAIL_LOG_RETENTION_DAYS', 90),
  // health check timeout
  defaultTimeoutMs: int('DEFAULT_TIMEOUT_MS', 10000),

  // security settings
  maxResponseBytes: int('MAX_RESPONSE_BYTES', 10 * 1024 * 1024),
  // max endpoints
  maxEndpoints: int('MAX_ENDPOINTS', 500),
  // allow private targets
  allowPrivateTargets: process.env.ALLOW_PRIVATE_TARGETS === 'true',
  // allowed CORS origins
  allowedOrigins: str('ALLOWED_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  // API key
  apiKey: str('API_KEY', ''),

  // report service URL
  reportServiceUrl: str('REPORT_SERVICE_URL', '').trim(),
  // HTTPS upgrade
  enableHttpsUpgrade: process.env.ENABLE_HTTPS_UPGRADE === 'true',
};
