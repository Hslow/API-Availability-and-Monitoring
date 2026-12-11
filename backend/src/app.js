const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const cors = require('cors');
const endpointRoutes = require('./modules/endpoints/endpoint.routes');
const dataRoutes = require('./modules/dataApi/data.routes');
const settingsRoutes = require('./modules/settings/settings.routes');
const errorHandler = require('./middleware/errorHandler');
const apiKeyAuth = require('./middleware/apiKeyAuth');
const { generalLimiter, reportLimiter, discoveryLimiter } = require('./middleware/rateLimiters');
const { createDiscoveryProxy, discoveryDisabled } = require('./middleware/discoveryProxy');
const { createReportProxy } = require('./middleware/reportProxy');
const env = require('./config/env');

const app = express();

// OWASP API8 (Security Misconfiguration): standard security headers - hides
// X-Powered-By, sets X-Content-Type-Options/X-Frame-Options/HSTS and friends.
//
// Integration fix: Helmet's default CSP also sends `upgrade-insecure-requests`, which makes
// browsers rewrite the dashboard's asset URLs to https:// - fine on localhost, but the page
// goes blank over plain HTTP on a LAN address (see env.enableHttpsUpgrade). Every other
// default directive is kept exactly as Helmet ships it.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: env.enableHttpsUpgrade ? {} : { 'upgrade-insecure-requests': null },
    },
  })
);

// OWASP API8: CORS is off (same-origin only) unless ALLOWED_ORIGINS is explicitly set,
// so a separately-hosted frontend has to be an intentional deployment choice, not a
// permissive default.
if (env.allowedOrigins.length > 0) {
  const origin = env.allowedOrigins.includes('*') ? '*' : env.allowedOrigins;
  app.use(cors({ origin }));
}

// Dashboard integration: optional pass-through to the report-generation service. Must be
// mounted BEFORE express.json() below - report payloads (thousands of check rows) are far
// larger than the 100kb JSON limit, and the proxy streams the body instead of parsing it.
if (env.reportServiceUrl) {
  app.use('/reports', reportLimiter, createReportProxy(env.reportServiceUrl));
}

// Combined product: pass-through to the local-discovery service (GET /discovery/status,
// POST /discovery/scan). Before express.json on purpose: neither route needs a body.
app.use('/discovery', discoveryLimiter, env.discoveryUrl ? createDiscoveryProxy(env.discoveryUrl) : discoveryDisabled);

// OWASP API4: explicit request body size limit (Express's own default is 100kb; stated
// here so the limit is a deliberate decision, not an implicit default).
app.use(express.json({ limit: '100kb' }));

// OWASP API4: general rate limiting backstop on all API traffic
app.use('/api', generalLimiter);

// OWASP API2: optional API-key gate, off unless API_KEY is configured (see apiKeyAuth.js)
app.use('/api', apiKeyAuth);

// REST API Layer (Section 4.5.1, Component 1). SEC4: no authentication is required in the
// initial implementation - the system is designed for deployment within a trusted network.
// (registrationLimiter is applied to POST specifically inside endpoint.routes.js, not
// here, so GET traffic like dashboard polling isn't throttled by the tighter limit.)
app.use('/api/endpoints', endpointRoutes);
app.use('/api/checks', dataRoutes.checksRouter);
app.use('/api/alerts', dataRoutes.alertsRouter);
app.use('/api/settings', settingsRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// --- Frontend attach point -------------------------------------------------
// Section 1.6.2.1 / 3.6.6: the frontend is a separate module communicating purely over
// REST. Dropping a built frontend's static output into /public (see public/README.md)
// makes this backend serve it directly, with non-API routes falling back to index.html
// for client-side routing - no backend code changes needed to attach a frontend later.
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const indexPath = path.join(publicDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.json({
    status: 'ok',
    message: 'API monitoring backend is running. No frontend attached yet - see public/README.md.',
  });
});

app.use(errorHandler);

module.exports = app;
