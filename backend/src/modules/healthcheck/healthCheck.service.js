const axios = require('axios');
const { performance } = require('perf_hooks');
const env = require('../../config/env');
const lock = require('./executionLock');
const { classify } = require('../metrics/classification');
const metricsService = require('../metrics/metrics.service');
const alertingService = require('../alerting/alerting.service');
const { assertSafeTarget, SsrfValidationError } = require('./ssrfGuard');
const logger = require('../../utils/logger');

// Human-readable reason for a request that never produced an HTTP response. Used by the
// dashboard's "Test now" button; scheduled checks still just classify these as "timeout".
function describeNetworkError(err) {
  const code = err && err.code;
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(err?.message || '')) {
    return `No response within ${Math.round(env.defaultTimeoutMs / 1000)} seconds`;
  }
  if (code === 'ECONNREFUSED') return 'Connection refused - nothing is listening at that address and port';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The host name could not be found (DNS lookup failed)';
  if (code === 'ECONNRESET') return 'The server closed the connection unexpectedly';
  if (code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || /maxContentLength/i.test(err?.message || '')) {
    return 'The response was larger than the allowed maximum size';
  }
  if (code && /CERT|SSL|TLS/i.test(code)) return `TLS/certificate problem (${code})`;
  return err && err.message ? err.message : 'The request failed before a response was received';
}

/**
 * Sends ONE request to the endpoint and classifies the result - nothing is recorded, no
 * alerting is evaluated, no lock is taken. Shared by the scheduler (via executeHealthCheck
 * below) and by POST /api/endpoints/test, so "Test now" behaves exactly like a real check.
 *
 * Throws SsrfValidationError if the target is not allowed.
 */
async function probeEndpoint(endpoint) {
  // OWASP API7 (SSRF): re-checked at execution time, not just registration time, since
  // DNS is not pinned - a hostname that resolved to a public IP when registered can
  // resolve to a private one later ("DNS rebinding"). A registration-time-only check
  // would be bypassable by anyone who controls the target hostname's DNS.
  await assertSafeTarget(endpoint.url);

  const start = performance.now();
  let statusCode = null;
  let payloadSize = 0;
  let timedOut = false;
  let error = null;

  try {
    const response = await axios.request({
      url: endpoint.url,
      method: endpoint.http_method,
      headers: endpoint.custom_headers || {},
      timeout: env.defaultTimeoutMs, // NFR1: default 10 second timeout
      maxRedirects: 0, // Section 4.3.3.2 alt flow: redirects are not followed
      validateStatus: () => true, // never throw on 4xx/5xx - classification handles all codes
      responseType: 'arraybuffer',
      // OWASP API4/API10: cap response size so a huge or malicious response body can't
      // exhaust memory (the request is buffered whole via responseType: 'arraybuffer').
      maxContentLength: env.maxResponseBytes,
      maxBodyLength: env.maxResponseBytes,
    });
    statusCode = response.status;
    payloadSize = response.data ? response.data.length : 0;
  } catch (err) {
    if (err.response) {
      // e.g. a redirect response surfaced as an error because maxRedirects is 0
      statusCode = err.response.status;
      payloadSize = err.response.data ? err.response.data.length : 0;
    } else {
      // Connection refused, DNS failure, aborted-on-timeout, malformed URL, response
      // too large (maxContentLength), etc. Section 4.3.3.2 alt flow: all of these are
      // classified as timeout.
      timedOut = true;
      error = describeNetworkError(err);
    }
  }

  const responseTime = Math.round(performance.now() - start);
  const classification = classify(statusCode, timedOut);
  return { statusCode, responseTime, payloadSize, classification, error };
}

// Use Case 2 (Section 4.3.3.2): execute one health check for a single endpoint
async function executeHealthCheck(endpoint) {
  if (!lock.acquireLock(endpoint.endpoint_id)) {
    // Alt flow: "If the per-endpoint execution lock is already held ... the new check is
    // skipped with a log entry; the scheduler retries on the next interval."
    logger.warn(`Skipping check for endpoint ${endpoint.endpoint_id} (${endpoint.url}): previous check still in progress`);
    return null;
  }

  let result;
  try {
    result = await probeEndpoint(endpoint);
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      // Do not record a check or evaluate alerting for a request that was never sent -
      // this isn't the monitored API failing, it's a configuration that became unsafe.
      logger.warn(`Blocked health check for endpoint ${endpoint.endpoint_id} (${endpoint.url}): ${err.message}`);
      return null;
    }
    throw err;
  } finally {
    lock.releaseLock(endpoint.endpoint_id);
  }

  const { statusCode, responseTime, payloadSize, classification } = result;
  const timestamp = new Date();

  await metricsService.recordCheck({
    endpoint_id: endpoint.endpoint_id,
    status_code: statusCode,
    response_time: responseTime,
    payload_size: payloadSize,
    classification,
    timestamp,
  });

  await alertingService.evaluateResult(endpoint, classification, timestamp);

  return { statusCode, responseTime, payloadSize, classification };
}

module.exports = { executeHealthCheck, probeEndpoint, describeNetworkError };
