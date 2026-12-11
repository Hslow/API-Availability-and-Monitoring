// Dashboard integration coverage: the opt-in /reports pass-through and the CSP fix.
jest.mock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[]]), query: jest.fn() }));

const http = require('http');
const request = require('supertest');

// A stand-in for the dashboard's report-generation service.
function startFakeReportService() {
  const seen = { requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.requests.push({ method: req.method, url: req.url, type: req.headers['content-type'], bytes: body.length });
      if (req.url === '/reports/pdf') {
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="r.pdf"' });
        return res.end(Buffer.from('%PDF-fake'));
      }
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
      res.end(`bytes=${body.length}`);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

function loadApp(env = {}) {
  jest.resetModules();
  jest.doMock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[]]), query: jest.fn() }));
  Object.assign(process.env, env);
  return require('../../src/app');
}

describe('/reports pass-through (REPORT_SERVICE_URL set)', () => {
  let fake;
  let app;
  beforeAll(async () => {
    fake = await startFakeReportService();
    app = loadApp({ REPORT_SERVICE_URL: `http://127.0.0.1:${fake.port}` });
  });
  afterAll(() => { delete process.env.REPORT_SERVICE_URL; fake.server.close(); });

  test('forwards POST /reports/pdf and returns the upstream file with its headers', async () => {
    const res = await request(app).post('/reports/pdf').send({ hello: 'world' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('r.pdf');
    expect(fake.seen.requests.at(-1)).toMatchObject({ method: 'POST', url: '/reports/pdf' });
  });

  test('a 2 MB body streams through intact (it is NOT subject to the 100kb JSON limit)', async () => {
    const big = { rows: 'x'.repeat(2 * 1024 * 1024) };
    const res = await request(app).post('/reports/csv').send(big);
    expect(res.status).toBe(200);
    const sent = fake.seen.requests.at(-1);
    expect(sent.url).toBe('/reports/csv');
    expect(sent.bytes).toBeGreaterThan(2 * 1024 * 1024);
  });

  test('rejects anything other than POST', async () => {
    const res = await request(app).get('/reports/pdf');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('POST');
  });

  test('never forwards paths outside the allow-list', async () => {
    const before = fake.seen.requests.length;
    const res = await request(app).post('/reports/../health').send({});
    expect([404, 405]).toContain(res.status);
    const res2 = await request(app).post('/reports/anything-else').send({});
    expect(res2.status).toBe(404);
    expect(fake.seen.requests.length).toBe(before);
  });

  test('returns 502 (not a hang or crash) when the report service is down', async () => {
    const dead = loadApp({ REPORT_SERVICE_URL: 'http://127.0.0.1:1' });
    const res = await request(dead).post('/reports/pdf').send({ a: 1 });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ error: true });
    delete process.env.REPORT_SERVICE_URL;
  });
});

describe('createReportProxy request guards', () => {
  const { createReportProxy, MAX_BODY_BYTES } = require('../../src/middleware/reportProxy');
  const proxy = createReportProxy('http://127.0.0.1:9');
  const fakeRes = () => {
    const r = { code: null, body: null };
    r.status = (c) => { r.code = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.set = () => r;
    return r;
  };

  test('413 when the declared body is larger than the cap', () => {
    const res = fakeRes();
    proxy({ method: 'POST', path: '/pdf', headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }, res);
    expect(res.code).toBe(413);
  });
  test('411 when Content-Length is missing', () => {
    const res = fakeRes();
    proxy({ method: 'POST', path: '/pdf', headers: {} }, res);
    expect(res.code).toBe(411);
  });
});

describe('/reports without REPORT_SERVICE_URL (feature off)', () => {
  test('is not proxied: POST /reports/pdf is a plain 404, as before this integration', async () => {
    delete process.env.REPORT_SERVICE_URL;
    const app = loadApp();
    const res = await request(app).post('/reports/pdf').send({});
    expect(res.status).toBe(404);
  });
});

describe('Content-Security-Policy (dashboard served from public/)', () => {
  afterEach(() => { delete process.env.ENABLE_HTTPS_UPGRADE; });

  test('by default no longer sends upgrade-insecure-requests, but keeps the rest of the policy', async () => {
    const res = await request(loadApp()).get('/health');
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  test('ENABLE_HTTPS_UPGRADE=true restores the stricter Helmet default', async () => {
    const res = await request(loadApp({ ENABLE_HTTPS_UPGRADE: 'true' })).get('/health');
    expect(res.headers['content-security-policy']).toContain('upgrade-insecure-requests');
  });
});
