jest.mock('../../src/config/db', () => ({ execute: jest.fn() }));
// Recipient checks do real DNS lookups - covered in alertEmail.test.js / googleMailbox.test.js.
jest.mock('../../src/modules/alerting/googleMailbox', () => ({
  ...jest.requireActual('../../src/modules/alerting/googleMailbox'),
  checkGoogleMailbox: jest.fn().mockResolvedValue({ google: true, provider: 'gmail' }),
}));

jest.mock('../../src/modules/healthcheck/scheduler', () => ({
  scheduleEndpoint: jest.fn(),
  rescheduleEndpoint: jest.fn(),
  unscheduleEndpoint: jest.fn(),
  initializeScheduler: jest.fn().mockResolvedValue(undefined),
}));
// SSRF checks do real DNS lookups - mocked here so integration tests stay fast and
// deterministic; the check itself is covered by tests/unit/ssrfGuard.test.js.
jest.mock('../../src/modules/healthcheck/ssrfGuard', () => ({
  assertSafeTarget: jest.fn().mockResolvedValue(undefined),
  SsrfValidationError: class SsrfValidationError extends Error {},
}));

const request = require('supertest');
const db = require('../../src/config/db');
const app = require('../../src/app');

describe('GET /health', () => {
  test('returns ok without touching the database', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('POST /api/endpoints', () => {
  beforeEach(() => jest.clearAllMocks());

  test('rejects an invalid payload with 400 (FR2: Input Validation)', async () => {
    const res = await request(app).post('/api/endpoints').send({ url: 'bad-url' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(true);
    expect(Array.isArray(res.body.details)).toBe(true);
  });

  test('registers a valid endpoint (FR1)', async () => {
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]]) // countEndpoints -> under MAX_ENDPOINTS
      .mockResolvedValueOnce([[]]) // urlExists check -> no existing match
      .mockResolvedValueOnce([{ insertId: 1 }]) // INSERT
      .mockResolvedValueOnce([[
        {
          endpoint_id: 1,
          url: 'https://api.example.com',
          http_method: 'GET',
          check_interval: 60,
          custom_headers: null,
          enabled: 1,
          alert_threshold: 3,
          alert_email: 'team@example.com',
        },
      ]]); // SELECT after insert

    const res = await request(app).post('/api/endpoints').send({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
    });

    expect(res.status).toBe(201);
    expect(res.body.url).toBe('https://api.example.com');
    expect(res.body.enabled).toBe(true);
  });

  test('rejects a duplicate URL with 409', async () => {
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]]) // countEndpoints
      .mockResolvedValueOnce([[{ endpoint_id: 5 }]]); // urlExists -> match found

    const res = await request(app).post('/api/endpoints').send({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
    });

    expect(res.status).toBe(409);
  });

  // Third pass (FR/NFR compliance) finding: two near-simultaneous registrations for the
  // same URL can both pass the urlExists() pre-check (mocked here as "no match" for both)
  // and race into the INSERT. Verified live against real MySQL that the loser gets mysql2's
  // `{ code: 'ER_DUP_ENTRY' }`; this confirms the controller now maps that specific error to
  // the same clean 409 instead of letting it fall through to errorHandler's generic 500.
  test('a database-level duplicate-key error on insert (registration race) still returns 409, not 500', async () => {
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]]) // countEndpoints
      .mockResolvedValueOnce([[]]); // urlExists -> no match (the race window)
    db.execute.mockImplementationOnce(() => {
      const err = new Error("Duplicate entry 'https://api.example.com' for key 'endpoints.idx_endpoints_url'");
      err.code = 'ER_DUP_ENTRY';
      err.errno = 1062;
      throw err;
    });

    const res = await request(app).post('/api/endpoints').send({
      url: 'https://api.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(true);
  });

  // NFR14 (Configuration Simplicity): "must require only essential parameters: URL, HTTP
  // method, and check interval" - alert_email must not be required.
  test('NFR14: registers successfully with no alert_email at all', async () => {
    db.execute
      .mockResolvedValueOnce([[{ count: 0 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ insertId: 2 }])
      .mockResolvedValueOnce([[
        {
          endpoint_id: 2,
          url: 'https://no-alert-email.example.com',
          http_method: 'GET',
          check_interval: 60,
          custom_headers: null,
          enabled: 1,
          alert_threshold: 3,
          alert_email: null,
        },
      ]]);

    const res = await request(app).post('/api/endpoints').send({
      url: 'https://no-alert-email.example.com',
      http_method: 'GET',
      check_interval: 60,
    });

    expect(res.status).toBe(201);
    expect(res.body.alert_email).toBeNull();
  });

  test('rejects registration with 429 once MAX_ENDPOINTS is reached (OWASP API4)', async () => {
    const originalMax = process.env.MAX_ENDPOINTS;
    process.env.MAX_ENDPOINTS = '2';
    jest.resetModules();
    jest.doMock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[{ count: 2 }]]) }));
    jest.doMock('../../src/modules/healthcheck/scheduler', () => ({
      scheduleEndpoint: jest.fn(),
      rescheduleEndpoint: jest.fn(),
      unscheduleEndpoint: jest.fn(),
      initializeScheduler: jest.fn().mockResolvedValue(undefined),
    }));
    jest.doMock('../../src/modules/healthcheck/ssrfGuard', () => ({
      assertSafeTarget: jest.fn().mockResolvedValue(undefined),
      SsrfValidationError: class SsrfValidationError extends Error {},
    }));
    const freshApp = require('../../src/app');

    const res = await request(freshApp).post('/api/endpoints').send({
      url: 'https://another.example.com',
      http_method: 'GET',
      check_interval: 60,
      alert_email: 'team@example.com',
    });

    expect(res.status).toBe(429);

    process.env.MAX_ENDPOINTS = originalMax;
    jest.resetModules();
  });
});

describe('GET /api/endpoints/:id', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns 404 for a missing endpoint', async () => {
    db.execute.mockResolvedValueOnce([[]]);
    const res = await request(app).get('/api/endpoints/999');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/checks', () => {
  beforeEach(() => jest.clearAllMocks());

  test('rejects an inverted date range with 400 (Use Case 4 alt flow)', async () => {
    const res = await request(app)
      .get('/api/checks')
      .query({ start_date: '2026-02-01', end_date: '2026-01-01' });
    expect(res.status).toBe(400);
  });

  test('returns data isolation - no write verbs are exposed on /api/checks', async () => {
    const post = await request(app).post('/api/checks').send({});
    expect(post.status).toBe(404); // no POST route registered at all (FR19)
  });

  // Second security/bug pass finding: a repeated query param (?endpoint_id=1&endpoint_id=2)
  // used to reach the database as an array and throw a raw SQL syntax error (500).
  test('rejects a repeated (array-valued) endpoint_id query param with 400, not 500', async () => {
    const res = await request(app).get('/api/checks?endpoint_id=1&endpoint_id=2');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(true);
  });

  test('rejects a repeated (array-valued) start_date query param with 400, not 500', async () => {
    const res = await request(app).get('/api/checks?start_date=a&start_date=b');
    expect(res.status).toBe(400);
  });

  test('rejects an unparseable start_date with 400 instead of silently passing the date check', async () => {
    const res = await request(app).get('/api/checks').query({ start_date: 'not-a-date' });
    expect(res.status).toBe(400);
  });

  // Third pass (FR/NFR compliance) finding: the checks table is documented to grow to
  // ~10.5M rows/year, but there was previously no way to page past the first 5000 rows.
  test('accepts an offset param and passes it through to the query (pagination)', async () => {
    db.execute.mockResolvedValueOnce([[]]);
    const res = await request(app).get('/api/checks').query({ offset: 100 });
    expect(res.status).toBe(200);
    const [sql] = db.execute.mock.calls[db.execute.mock.calls.length - 1];
    expect(sql).toMatch(/OFFSET 100/);
  });

  test('rejects a repeated (array-valued) offset query param with 400, not 500', async () => {
    const res = await request(app).get('/api/checks?offset=1&offset=2');
    expect(res.status).toBe(400);
  });
});

describe('GET /api/alerts', () => {
  test('rejects a repeated (array-valued) endpoint_id query param with 400, not 500', async () => {
    const res = await request(app).get('/api/alerts?endpoint_id=1&endpoint_id=2');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(true);
  });

  // Third pass (FR/NFR compliance) finding: Query 4.6.7.4 in the thesis's own database
  // design section treats "filter alerts by resolved status" as an expected access pattern
  // (idx_alerts_resolved exists specifically for it), but there was no way to do that filter
  // through the REST API at all.
  test('filters by resolved status', async () => {
    db.execute.mockResolvedValueOnce([[]]);
    const res = await request(app).get('/api/alerts').query({ resolved: 'false' });
    expect(res.status).toBe(200);
    const [sql, params] = db.execute.mock.calls[db.execute.mock.calls.length - 1];
    expect(sql).toMatch(/resolved = \?/);
    expect(params).toContain(false);
  });

  test('accepts an offset param for pagination', async () => {
    db.execute.mockResolvedValueOnce([[]]);
    const res = await request(app).get('/api/alerts').query({ offset: 50 });
    expect(res.status).toBe(200);
    const [sql] = db.execute.mock.calls[db.execute.mock.calls.length - 1];
    expect(sql).toMatch(/OFFSET 50/);
  });
});
