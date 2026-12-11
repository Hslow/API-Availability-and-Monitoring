const service = require('./endpoint.service');
const { validateEndpointInput, validateEmail, normalizeEmail, isValidUrl } = require('./endpoint.validation');
const { sendTestEmail } = require('../alerting/mailer');
const { smtpStatus, describeSmtpError, fromAddress } = require('../alerting/smtp');
const { checkGoogleMailbox, MailboxCheckUnavailableError, GOOGLE_ONLY_HINT } = require('../alerting/googleMailbox');

// Alerts are only ever emailed to Google-hosted mailboxes (Gmail or Google Workspace).
// Returns null when `email` is acceptable, otherwise { status, body } to send back.
async function googleRecipientProblem(email) {
  try {
    const result = await checkGoogleMailbox(email);
    if (result.google) return null;
    const message = `${result.reason} ${GOOGLE_ONLY_HINT}`;
    return { status: 400, body: { error: true, code: 'ALERT_EMAIL_NOT_GOOGLE', message, details: [message] } };
  } catch (err) {
    if (err instanceof MailboxCheckUnavailableError) {
      return { status: 503, body: { error: true, code: 'ALERT_EMAIL_CHECK_UNAVAILABLE', message: err.message } };
    }
    throw err;
  }
}
const logger = require('../../utils/logger');
const { maskEmail } = require('../../utils/maskEmail');
const scheduler = require('../healthcheck/scheduler');
const dataService = require('../dataApi/data.service');
const alertingService = require('../alerting/alerting.service');
const { assertSafeTarget, SsrfValidationError } = require('../healthcheck/ssrfGuard');
const { probeEndpoint } = require('../healthcheck/healthCheck.service');
const env = require('../../config/env');

// POST /api/endpoints - FR1 (Endpoint Registration), FR2 (Input Validation)
async function register(req, res) {
  const { valid, errors, value } = validateEndpointInput(req.body);
  if (!valid) {
    return res.status(400).json({ error: true, message: 'Validation failed', details: errors });
  }

  // OWASP API4: cap total registered endpoints well above the documented 100-endpoint
  // target (NFR3) so registration can't grow the scheduler's workload unboundedly.
  if ((await service.countEndpoints()) >= env.maxEndpoints) {
    return res.status(429).json({
      error: true,
      message: `Maximum number of registered endpoints (${env.maxEndpoints}) reached`,
    });
  }

  if (await service.urlExists(value.url)) {
    return res.status(409).json({ error: true, message: 'An endpoint with this URL is already registered' });
  }

  // OWASP API7 (SSRF): reject targets that resolve to private/internal/reserved addresses
  try {
    await assertSafeTarget(value.url);
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      return res.status(400).json({ error: true, message: err.message });
    }
    throw err;
  }

  if (value.alert_email) {
    const problem = await googleRecipientProblem(value.alert_email);
    if (problem) return res.status(problem.status).json(problem.body);
  }

  // Documentation/requirements-compliance pass finding: the urlExists() check above and
  // this INSERT are two separate round trips, so two near-simultaneous registrations for
  // the same URL can both pass the check above and race into createEndpoint(). Without
  // this, the loser gets an unhandled 500 instead of the documented 409 - see
  // endpoint.service.js for the full explanation and a live-verified reproduction.
  let endpoint;
  try {
    endpoint = await service.createEndpoint(value);
  } catch (err) {
    if (err instanceof service.DuplicateUrlError) {
      return res.status(409).json({ error: true, message: err.message });
    }
    throw err;
  }
  scheduler.scheduleEndpoint(endpoint);
  res.status(201).json(endpoint);
}

// GET /api/endpoints - FR3 (Endpoint Retrieval) + Use Case 4 (list with current status).
// Section 3.4.1.1 and Section 3.6.6/4.3.3.4 both describe this as the same GET /api/endpoints
// route (one via Endpoint Management, one via REST Data API); it is implemented once here,
// returning each endpoint joined with its most recent check result.
async function list(req, res) {
  const endpoints = await dataService.getEndpointsWithStatus();
  res.json(endpoints);
}

async function getOne(req, res) {
  const endpoint = await service.getEndpointById(req.params.id);
  if (!endpoint) return res.status(404).json({ error: true, message: 'Endpoint not found' });
  res.json(endpoint);
}

// PUT /api/endpoints/:id - FR4 (Endpoint Update)
async function update(req, res) {
  const existing = await service.getEndpointById(req.params.id);
  if (!existing) return res.status(404).json({ error: true, message: 'Endpoint not found' });

  const { valid, errors, value } = validateEndpointInput(req.body, { partial: true });
  if (!valid) return res.status(400).json({ error: true, message: 'Validation failed', details: errors });

  if (value.url && (await service.urlExists(value.url, existing.endpoint_id))) {
    return res.status(409).json({ error: true, message: 'An endpoint with this URL is already registered' });
  }

  if (value.url) {
    try {
      await assertSafeTarget(value.url);
    } catch (err) {
      if (err instanceof SsrfValidationError) {
        return res.status(400).json({ error: true, message: err.message });
      }
      throw err;
    }
  }

  if (value.alert_email) {
    const problem = await googleRecipientProblem(value.alert_email);
    if (problem) return res.status(problem.status).json(problem.body);
  }

  let updated;
  try {
    updated = await service.updateEndpoint(req.params.id, value);
  } catch (err) {
    if (err instanceof service.DuplicateUrlError) {
      return res.status(409).json({ error: true, message: err.message });
    }
    throw err;
  }
  scheduler.rescheduleEndpoint(updated);
  res.json(updated);
}

// DELETE /api/endpoints/:id - FR5 (Endpoint Deletion). CASCADE in the schema removes
// associated checks/alerts; the scheduler and in-memory alert state are cleared too.
async function remove(req, res) {
  const existing = await service.getEndpointById(req.params.id);
  if (!existing) return res.status(404).json({ error: true, message: 'Endpoint not found' });
  await service.deleteEndpoint(req.params.id);
  scheduler.unscheduleEndpoint(req.params.id);
  alertingService.resetState(Number(req.params.id));
  res.status(204).send();
}

// POST /api/endpoints/test - "Test now": send ONE request to a URL before (or without)
// saving it, like Postman's Send. Same validation and SSRF guard as registration, but
// nothing is stored, scheduled or alerted on. check_interval is not needed to test, so
// only url/http_method/custom_headers are validated.
async function test(req, res) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const { valid, errors, value } = validateEndpointInput(
    { url: body.url, http_method: body.http_method ?? 'GET', custom_headers: body.custom_headers },
    { partial: true }
  );
  if (!valid || !value.url) {
    const details = errors.length ? errors : ['url must be a valid http(s) URL'];
    return res.status(400).json({ error: true, message: 'Validation failed', details });
  }

  let result;
  try {
    result = await probeEndpoint({
      url: value.url,
      http_method: value.http_method,
      custom_headers: value.custom_headers ? JSON.parse(value.custom_headers) : null,
    });
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      return res.status(400).json({ error: true, message: err.message });
    }
    throw err;
  }

  res.json({
    url: value.url,
    http_method: value.http_method,
    status_code: result.statusCode,
    response_time: result.responseTime,
    payload_size: result.payloadSize,
    classification: result.classification,
    error: result.error,
  });
}

// POST /api/endpoints/test-email - "Send test email": sends one message to exactly the
// address entered, so the user can confirm alert delivery (and the SMTP settings) up front.
async function testEmail(req, res) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const raw = typeof body.alert_email === 'string' ? body.alert_email.trim() : '';
  if (!validateEmail(raw)) {
    return res.status(400).json({ error: true, message: 'Validation failed', details: ['alert_email must be a valid email address'] });
  }
  const to = normalizeEmail(raw);
  const problem = await googleRecipientProblem(to);
  if (problem) return res.status(problem.status).json(problem.body);
  const smtp = smtpStatus();
  if (!smtp.configured) {
    return res.status(503).json({
      error: true,
      code: 'SMTP_NOT_CONFIGURED',
      message: `Alert emails can't be sent yet. ${smtp.problem}`,
    });
  }
  const endpointUrl = isValidUrl(body.url) ? new URL(body.url).href : null;
  try {
    await sendTestEmail({ to, endpointUrl });
  } catch (err) {
    logger.warn(`Test email to ${maskEmail(to)} failed: ${err.message}`);
    return res.status(502).json({ error: true, code: 'SMTP_FAILED', message: describeSmtpError(err) });
  }
  res.json({ sent: true, to, from: fromAddress() });
}

module.exports = { register, list, getOne, update, remove, test, testEmail };
