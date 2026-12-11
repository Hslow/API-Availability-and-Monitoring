// POST /api/endpoints/test - the dashboard's "Test now" button.
jest.mock('axios');
jest.mock('../../src/config/db', () => ({ execute: jest.fn() }));
jest.mock('../../src/modules/healthcheck/scheduler', () => ({
  scheduleEndpoint: jest.fn(),
  rescheduleEndpoint: jest.fn(),
  unscheduleEndpoint: jest.fn(),
  initializeScheduler: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/modules/healthcheck/ssrfGuard', () => {
  class SsrfValidationError extends Error {}
  return { assertSafeTarget: jest.fn().mockResolvedValue(undefined), SsrfValidationError };
});
jest.mock('../../src/modules/metrics/metrics.service');

const axios = require('axios');
const request = require('supertest');
const db = require('../../src/config/db');
const scheduler = require('../../src/modules/healthcheck/scheduler');
const metricsService = require('../../src/modules/metrics/metrics.service');
const { assertSafeTarget, SsrfValidationError } = require('../../src/modules/healthcheck/ssrfGuard');
const app = require('../../src/app');

describe('POST /api/endpoints/test', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    assertSafeTarget.mockResolvedValue(undefined);
  });

  test('checks the URL once and returns the result without saving anything', async () => {
    axios.request.mockResolvedValue({ status: 200, data: Buffer.from('hello') });
    const res = await request(app).post('/api/endpoints/test').send({ url: 'https://api.example.com/x', http_method: 'get' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      url: 'https://api.example.com/x', http_method: 'GET', status_code: 200,
      payload_size: 5, classification: 'success', error: null,
    });
    expect(axios.request.mock.calls[0][0]).toMatchObject({ method: 'GET', maxRedirects: 0 });
    expect(db.execute).not.toHaveBeenCalled();
    expect(metricsService.recordCheck).not.toHaveBeenCalled();
    expect(scheduler.scheduleEndpoint).not.toHaveBeenCalled();
  });

  test('defaults to GET and does not require check_interval', async () => {
    axios.request.mockResolvedValue({ status: 503, data: Buffer.alloc(0) });
    const res = await request(app).post('/api/endpoints/test').send({ url: 'https://api.example.com/x' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ http_method: 'GET', status_code: 503, classification: '5xx' });
  });

  test('reports a network failure with a readable reason (still 200: the test itself ran)', async () => {
    axios.request.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const res = await request(app).post('/api/endpoints/test').send({ url: 'https://api.example.com/x' });
    expect(res.status).toBe(200);
    expect(res.body.status_code).toBeNull();
    expect(res.body.classification).toBe('timeout');
    expect(res.body.error).toMatch(/Connection refused/);
  });

  test('rejects a missing or invalid URL with 400 and details', async () => {
    for (const body of [{}, { url: 'not a url' }, { url: 'ftp://x.test' }]) {
      const res = await request(app).post('/api/endpoints/test').send(body);
      expect(res.status).toBe(400);
      expect(res.body.details).toEqual(['url must be a valid http(s) URL']);
    }
    expect(axios.request).not.toHaveBeenCalled();
  });

  test('rejects an unsupported method and credential headers', async () => {
    let res = await request(app).post('/api/endpoints/test').send({ url: 'https://x.test', http_method: 'TRACE' });
    expect(res.status).toBe(400);
    res = await request(app).post('/api/endpoints/test').send({ url: 'https://x.test', custom_headers: { Authorization: 'x' } });
    expect(res.status).toBe(400);
    expect(axios.request).not.toHaveBeenCalled();
  });

  test('applies the SSRF guard and returns its message as a 400', async () => {
    assertSafeTarget.mockRejectedValue(new SsrfValidationError('Target resolves to a private address'));
    const res = await request(app).post('/api/endpoints/test').send({ url: 'http://10.0.0.1/' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/private/);
    expect(axios.request).not.toHaveBeenCalled();
  });
});
