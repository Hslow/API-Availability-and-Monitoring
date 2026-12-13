const crypto = require('crypto');
const env = require('../config/env');

// constant-time comparison
function safeEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// API key middleware
module.exports = function apiKeyAuth(req, res, next) {
  if (!env.apiKey) return next();
  const provided = req.get('X-API-Key');
  if (provided && safeEqual(provided, env.apiKey)) return next();
  res.status(401).json({ error: true, message: 'Missing or invalid X-API-Key header' });
};
