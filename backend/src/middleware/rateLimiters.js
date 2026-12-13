const rateLimit = require('express-rate-limit');

// rate limiter factory
function factory(options) {
  return rateLimit({ standardHeaders: true, legacyHeaders: false, ...options });
}

// skip limiter in tests
function bypassInTest(limiter) {
  return process.env.NODE_ENV === 'test' ? (req, res, next) => next() : limiter;
}

// general API limiter
const generalLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 300,
    message: { error: true, message: 'Too many requests, please try again shortly' },
  })
);

// registration limiter
const registrationLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 30,
    message: { error: true, message: 'Too many endpoint registrations, please try again shortly' },
  })
);

// test now limiter
const testLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 20,
    message: { error: true, message: 'Too many test requests, please wait a moment and try again' },
  })
);

// test email limiter
const emailTestLimiter = bypassInTest(
  factory({
    windowMs: 10 * 60 * 1000,
    limit: 5,
    message: { error: true, message: 'Too many test emails. Wait a few minutes and try again' },
  })
);

// email settings limiter
const settingsLimiter = bypassInTest(
  factory({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    message: { error: true, message: 'Too many attempts to change the email settings. Wait 15 minutes and try again' },
  })
);

// report limiter
const reportLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 30,
    message: { error: true, message: 'Too many report requests, please try again shortly' },
  })
);

// discovery limiter
const discoveryLimiter = bypassInTest(
  factory({
    windowMs: 60 * 1000,
    limit: 120,
    message: { error: true, message: 'Too many discovery requests, please try again shortly' },
  })
);

module.exports = { generalLimiter, registrationLimiter, testLimiter, emailTestLimiter, settingsLimiter, reportLimiter, discoveryLimiter, factory };
