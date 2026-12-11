const crypto = require('crypto');
const env = require('../config/env');

// Debugging/logic-flaw pass finding (small, opportunistic security fix rather than a logic
// bug): `provided === env.apiKey` is a plain string comparison, which short-circuits at the
// first mismatched byte - the comparison takes measurably longer the more of the key an
// attacker gets right, in principle letting a key be recovered byte-by-byte via timing
// rather than needing the whole thing at once. Low real-world risk here (this key gates an
// internal monitoring API, not a login), but a constant-time comparison is a one-line fix
// with no downside, so there's no reason to leave the shortcut in.
function safeEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  // timingSafeEqual throws on length mismatch rather than returning false, and comparing
  // buffers of different lengths is itself something a naive `===` fallback would leak
  // timing on - so pad to equal length before comparing, and let a length mismatch alone
  // (checked separately, non-secret-dependent) decide the outcome.
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA); // keep timing consistent with the equal-length path
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// OWASP API2: optional API-key authentication, off by default. SEC4 / Section 1.6.2.2
// explicitly do not require authentication for the initial, trusted-network deployment,
// so this stays disabled unless the operator sets API_KEY - it never changes default
// behaviour, but gives anyone deploying somewhere less trusted a real switch to flip.
module.exports = function apiKeyAuth(req, res, next) {
  if (!env.apiKey) return next(); // disabled - matches documented SEC4 default
  const provided = req.get('X-API-Key');
  if (provided && safeEqual(provided, env.apiKey)) return next();
  res.status(401).json({ error: true, message: 'Missing or invalid X-API-Key header' });
};
