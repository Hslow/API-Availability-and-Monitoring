const axios = require('axios');
const { performance } = require('perf_hooks');
const env = require('../../config/env');
const lock = require('./executionLock');
const { classify } = require('../metrics/classification');
const metricsService = require('../metrics/metrics.service');
const alertingService = require('../alerting/alerting.service');
const { assertSafeTarget, SsrfValidationError } = require('./ssrfGuard');
const logger = require('../../utils/logger');

// network error messages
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

// send one request
async function probeEndpoint(endpoint) {
  // SSRF check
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
      timeout: env.defaultTimeoutMs,
      maxRedirects: 0,
      validateStatus: () => true,
      responseType: 'arraybuffer',
      // response size limit
      maxContentLength: env.maxResponseBytes,
      maxBodyLength: env.maxResponseBytes,
    });
    statusCode = response.status;
    payloadSize = response.data ? response.data.length : 0;
  } catch (err) {
    if (err.response) {
      statusCode = err.response.status;
      payloadSize = err.response.data ? err.response.data.length : 0;
    } else {
      // timeout / network error
      timedOut = true;
      error = describeNetworkError(err);
    }
  }

  const responseTime = Math.round(performance.now() - start);
  const classification = classify(statusCode, timedOut);
  return { statusCode, responseTime, payloadSize, classification, error };
}

// execute health check
async function executeHealthCheck(endpoint) {
  if (!lock.acquireLock(endpoint.endpoint_id)) {
    // skip if already running
    logger.warn(`Skipping check for endpoint ${endpoint.endpoint_id} (${endpoint.url}): previous check still in progress`);
    return null;
  }

  let result;
  try {
    result = await probeEndpoint(endpoint);
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      // blocked target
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
