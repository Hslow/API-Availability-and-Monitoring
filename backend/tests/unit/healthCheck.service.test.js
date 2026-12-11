jest.mock('axios');
jest.mock('../../src/modules/healthcheck/ssrfGuard');
jest.mock('../../src/modules/metrics/metrics.service');
jest.mock('../../src/modules/alerting/alerting.service');

const axios = require('axios');
const { assertSafeTarget, SsrfValidationError } = require('../../src/modules/healthcheck/ssrfGuard');
const metricsService = require('../../src/modules/metrics/metrics.service');
const alertingService = require('../../src/modules/alerting/alerting.service');
const lock = require('../../src/modules/healthcheck/executionLock');
const { executeHealthCheck, probeEndpoint } = require('../../src/modules/healthcheck/healthCheck.service');

const endpoint = {
  endpoint_id: 1,
  url: 'https://api.example.com/status',
  http_method: 'GET',
  custom_headers: null,
  alert_threshold: 3,
  alert_email: 'team@example.com',
};

describe('executeHealthCheck', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    lock.releaseLock(endpoint.endpoint_id);
    assertSafeTarget.mockResolvedValue(undefined);
  });

  test('passes a size cap (maxContentLength/maxBodyLength) to axios', async () => {
    axios.request.mockResolvedValue({ status: 200, data: Buffer.from('ok') });
    await executeHealthCheck(endpoint);
    const callArgs = axios.request.mock.calls[0][0];
    expect(callArgs.maxContentLength).toBeGreaterThan(0);
    expect(callArgs.maxBodyLength).toBeGreaterThan(0);
    expect(callArgs.maxRedirects).toBe(0);
  });

  test('re-checks the SSRF guard at execution time, not just registration time', async () => {
    axios.request.mockResolvedValue({ status: 200, data: Buffer.from('ok') });
    await executeHealthCheck(endpoint);
    expect(assertSafeTarget).toHaveBeenCalledWith(endpoint.url);
  });

  test('a target that becomes unsafe (e.g. DNS rebinding) is blocked, not recorded as a check', async () => {
    assertSafeTarget.mockRejectedValue(new SsrfValidationError('resolves to a private address'));
    const result = await executeHealthCheck(endpoint);
    expect(result).toBeNull();
    expect(axios.request).not.toHaveBeenCalled();
    expect(metricsService.recordCheck).not.toHaveBeenCalled();
    expect(alertingService.evaluateResult).not.toHaveBeenCalled();
  });

  test('releases the execution lock even when blocked by the SSRF guard', async () => {
    assertSafeTarget.mockRejectedValue(new SsrfValidationError('blocked'));
    await executeHealthCheck(endpoint);
    expect(lock.isLocked(endpoint.endpoint_id)).toBe(false);
  });

  test('a successful check still records metrics and evaluates alerting as before', async () => {
    axios.request.mockResolvedValue({ status: 200, data: Buffer.from('ok') });
    await executeHealthCheck(endpoint);
    expect(metricsService.recordCheck).toHaveBeenCalledTimes(1);
    expect(alertingService.evaluateResult).toHaveBeenCalledTimes(1);
  });
});

describe('probeEndpoint ("Test now")', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    assertSafeTarget.mockResolvedValue(undefined);
  });

  test('returns the result without recording a check or touching alerting', async () => {
    axios.request.mockResolvedValue({ status: 204, data: Buffer.alloc(0) });
    const result = await probeEndpoint(endpoint);
    expect(result).toMatchObject({ statusCode: 204, classification: 'success', error: null });
    expect(typeof result.responseTime).toBe('number');
    expect(metricsService.recordCheck).not.toHaveBeenCalled();
    expect(alertingService.evaluateResult).not.toHaveBeenCalled();
  });

  test('explains a refused connection in plain words', async () => {
    axios.request.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const result = await probeEndpoint(endpoint);
    expect(result.classification).toBe('timeout');
    expect(result.error).toMatch(/Connection refused/);
  });

  test('explains a DNS failure and a timeout', async () => {
    axios.request.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    expect((await probeEndpoint(endpoint)).error).toMatch(/could not be found/);
    axios.request.mockRejectedValueOnce(Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }));
    expect((await probeEndpoint(endpoint)).error).toMatch(/No response within 10 seconds/);
  });

  test('propagates an SSRF rejection so the caller can report it', async () => {
    assertSafeTarget.mockRejectedValue(new SsrfValidationError('resolves to a private address'));
    await expect(probeEndpoint(endpoint)).rejects.toBeInstanceOf(SsrfValidationError);
    expect(axios.request).not.toHaveBeenCalled();
  });
});
