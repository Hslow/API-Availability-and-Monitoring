const http = require('http');
const https = require('https');
const { URL } = require('url');

// allowed report routes
const ALLOWED_PATHS = new Set(['/pdf', '/csv']);
const MAX_BODY_BYTES = 26 * 1024 * 1024;
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'content-length'];

function createReportProxy(targetBase, { timeoutMs = 60000 } = {}) {
  const target = new URL(targetBase);
  const client = target.protocol === 'https:' ? https : http;
  const basePath = target.pathname.replace(/\/+$/, '');

  return function reportProxy(req, res) {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      return res.status(405).json({ error: true, message: 'Method not allowed' });
    }
    const path = req.path;
    if (!ALLOWED_PATHS.has(path)) {
      return res.status(404).json({ error: true, message: 'Not found' });
    }
    const declaredLength = Number(req.headers['content-length']);
    if (!Number.isFinite(declaredLength)) {
      return res.status(411).json({ error: true, message: 'Content-Length is required' });
    }
    if (declaredLength > MAX_BODY_BYTES) {
      return res.status(413).json({ error: true, message: 'Report request is too large' });
    }

    const upstream = client.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: 'POST',
        path: `${basePath}/reports${path}`,
        headers: {
          'content-type': req.headers['content-type'] || 'application/json',
          'content-length': declaredLength,
          accept: req.headers.accept || '*/*',
        },
        timeout: timeoutMs,
      },
      (upstreamRes) => {
        res.status(upstreamRes.statusCode || 502);
        FORWARDED_RESPONSE_HEADERS.forEach((h) => {
          if (upstreamRes.headers[h]) res.setHeader(h, upstreamRes.headers[h]);
        });
        upstreamRes.pipe(res);
      }
    );

    upstream.on('timeout', () => upstream.destroy(new Error('Report service timed out')));
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).json({ error: true, message: 'Report service is unavailable' });
      } else {
        res.destroy();
      }
    });
    // stop upstream on abort
    req.on('aborted', () => upstream.destroy());

    req.pipe(upstream);
  };
}

module.exports = { createReportProxy, ALLOWED_PATHS, MAX_BODY_BYTES };
