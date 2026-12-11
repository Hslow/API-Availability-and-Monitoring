const http = require('http');
const https = require('https');
const { URL } = require('url');

// Pass-through from /discovery/* on this backend to the local-discovery service.
// Deliberately a fixed two-route allow-list, never a general proxy:
//   GET  /discovery/status -> /api/status
//   POST /discovery/scan   -> /api/scan   (browser Origin must be this machine)
const ROUTES = { 'GET /status': '/api/status', 'POST /scan': '/api/scan' };
const KNOWN_PATHS = new Set(['/status', '/scan']);
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// No Origin header (curl, same-origin GET) is fine. A browser POST from another site is not.
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let u;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.host === req.headers.host) return true;
  return LOOPBACK_NAMES.has(u.hostname);
}

function createDiscoveryProxy(targetBase, { timeoutMs = 15000 } = {}) {
  const target = new URL(targetBase);
  const client = target.protocol === 'https:' ? https : http;

  return function discoveryProxy(req, res) {
    res.set('Cache-Control', 'no-store');
    const upstreamPath = ROUTES[`${req.method} ${req.path}`];
    if (!upstreamPath) {
      if (KNOWN_PATHS.has(req.path)) {
        res.set('Allow', req.path === '/status' ? 'GET' : 'POST');
        return res.status(405).json({ error: true, message: 'Method not allowed' });
      }
      return res.status(404).json({ error: true, message: 'Not found' });
    }
    if (req.method === 'POST' && !originAllowed(req)) {
      return res.status(403).json({ error: true, message: 'Cross-origin request refused' });
    }

    const upstream = client.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path: upstreamPath,
        headers: { accept: 'application/json' },
        timeout: timeoutMs,
      },
      (up) => {
        res.status(up.statusCode || 502);
        if (up.headers['content-type']) res.setHeader('content-type', up.headers['content-type']);
        up.pipe(res);
      }
    );
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).json({ error: true, message: 'The local-discovery service is not running' });
      } else {
        res.destroy();
      }
    });
    upstream.end();
  };
}

function discoveryDisabled(req, res) {
  res.status(404).json({ error: true, message: 'Local discovery is not enabled (DISCOVERY_URL is not set)' });
}

module.exports = { createDiscoveryProxy, discoveryDisabled, originAllowed };
