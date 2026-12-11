const rateLimit = require('express-rate-limit');

// OWASP API4 (Unrestricted Resource Consumption): without any rate limiting, a client
// could flood POST /api/endpoints (each registration also does DNS/SSRF checks and
// database writes) or hammer the read endpoints. Disabled under NODE_ENV=test so the
// existing integration test suite (many requests against one shared app instance in a
// single test run) isn't affected by limiter state; rateLimiters.test.js exercises the
// actual limiting behaviour against an isolated instance instead.
// factory() always builds a real express-rate-limit instance - kept separate from the
// NODE_ENV=test bypass below so the limiting logic itself stays independently testable
// (see tests/unit/rateLimiters.test.js) rather than only testable by unsetting NODE_ENV.
function factory(options) {
  return rateLimit({ standardHeaders: true, legacyHeaders: false, ...options });
}

// Disabled under NODE_ENV=test so the existing integration test suite (many requests
// against one shared app instance within a single test run) isn't affected by limiter
// state carrying over between test cases.
function bypassInTest(limiter) {
  return process.env.NODE_ENV === 'test' ? (req, res, next) => next() : limiter;
}

// General API traffic: generous, mainly a backstop against runaway clients/scripts
const generalLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 300,
    message: { error: true, message: 'Too many requests, please try again shortly' },
  })
);

// Registration is the more expensive/abusable path (DNS lookups, DB writes, scheduler
// growth up to MAX_ENDPOINTS) so it gets a tighter limit than general read traffic.
const registrationLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 30,
    message: { error: true, message: 'Too many endpoint registrations, please try again shortly' },
  })
);

// "Test now" (POST /api/endpoints/test) sends an outbound request on demand - without a
// limit it would turn the backend into a free request relay, so it gets its own budget.
const testLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 20,
    message: { error: true, message: 'Too many test requests, please wait a moment and try again' },
  })
);

// "Send test email" mails whatever address is typed in - kept very tight so the backend
// can't be used to send bulk mail.
const emailTestLimiter = bypassInTest(
  factory({
    windowMs: 10 * 60 * 1000,
    limit: 5,
    message: { error: true, message: 'Too many test emails. Wait a few minutes and try again' },
  })
);

// Email settings: saving signs in to Gmail with the submitted password, so it is kept tight -
// enough for a few typos, not enough to guess passwords or get the account locked.
const settingsLimiter = bypassInTest(
  factory({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    message: { error: true, message: 'Too many attempts to change the email settings. Wait 15 minutes and try again' },
  })
);

// Report generation (CPU-heavy PDF rendering) gets its own, tighter budget.
const reportLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 30,
    message: { error: true, message: 'Too many report requests, please try again shortly' },
  })
);

// Local-discovery pass-through: the page polls /discovery/status; scans are throttled again upstream.
const discoveryLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 120,
    message: { error: true, message: 'Too many discovery requests, please try again shortly' },
  })
);

module.exports = { generalLimiter, registrationLimiter, testLimiter, emailTestLimiter, settingsLimiter, reportLimiter, discoveryLimiter, factory };
