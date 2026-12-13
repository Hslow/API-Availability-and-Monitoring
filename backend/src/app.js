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

// security headers
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: env.enableHttpsUpgrade ? {} : { 'upgrade-insecure-requests': null },
    },
  })
);

// CORS settings
if (env.allowedOrigins.length > 0) {
  const origin = env.allowedOrigins.includes('*') ? '*' : env.allowedOrigins;
  app.use(cors({ origin }));
}

// report service proxy
if (env.reportServiceUrl) {
  app.use('/reports', reportLimiter, createReportProxy(env.reportServiceUrl));
}

// discovery service proxy
app.use('/discovery', discoveryLimiter, env.discoveryUrl ? createDiscoveryProxy(env.discoveryUrl) : discoveryDisabled);

// request body limit
app.use(express.json({ limit: '100kb' }));

// rate limiting
app.use('/api', generalLimiter);

// API key check
app.use('/api', apiKeyAuth);

// API routes
app.use('/api/endpoints', endpointRoutes);
app.use('/api/checks', dataRoutes.checksRouter);
app.use('/api/alerts', dataRoutes.alertsRouter);
app.use('/api/settings', settingsRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// serve frontend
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
