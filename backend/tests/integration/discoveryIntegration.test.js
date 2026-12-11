// Combined product: /discovery pass-through to the local-discovery service.
jest.mock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[]]), query: jest.fn() }));
const http = require('http');
const request = require('supertest');

function startFakeDiscovery() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, host: req.headers.host });
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/status') return res.end(JSON.stringify({ services: [], intervalSeconds: 30 }));
    if (req.method === 'POST' && req.url === '/api/scan') { res.statusCode = 202; return res.end(JSON.stringify({ started: true })); }
    res.statusCode = 404; res.end('{}');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, seen, port: server.address().port })));
}
function loadApp(env = {}) {
  jest.resetModules();
  jest.doMock('../../src/config/db', () => ({ execute: jest.fn().mockResolvedValue([[]]), query: jest.fn() }));
  delete process.env.DISCOVERY_URL;
  Object.assign(process.env, env);
  return require('../../src/app');
}

describe('discovery disabled (DISCOVERY_URL unset)', () => {
  test('GET /discovery/status -> 404 with an explanation, so the dashboard hides its tab', async () => {
    const res = await request(loadApp()).get('/discovery/status');
    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/not enabled/);
  });
});

describe('discovery enabled', () => {
  let fake, app;
  beforeAll(async () => { fake = await startFakeDiscovery(); app = loadApp({ DISCOVERY_URL: `http://127.0.0.1:${fake.port}` }); });
  afterAll(() => { delete process.env.DISCOVERY_URL; fake.server.close(); });

  test('GET /discovery/status is forwarded to /api/status and never cached', async () => {
    const res = await request(app).get('/discovery/status');
    expect(res.status).toBe(200);
    expect(res.body.intervalSeconds).toBe(30);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(fake.seen.at(-1)).toMatchObject({ method: 'GET', url: '/api/status' });
  });
  test('the upstream sees ITS OWN Host header (so its DNS-rebinding guard passes)', async () => {
    await request(app).get('/discovery/status');
    expect(fake.seen.at(-1).host).toBe(`127.0.0.1:${fake.port}`);
  });
  test('POST /discovery/scan is forwarded to /api/scan', async () => {
    const res = await request(app).post('/discovery/scan');
    expect(res.status).toBe(202);
    expect(fake.seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/scan' });
  });
  test('POST /discovery/scan from a foreign browser Origin is refused and not forwarded', async () => {
    const before = fake.seen.length;
    const res = await request(app).post('/discovery/scan').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(fake.seen.length).toBe(before);
  });
  test('POST from a localhost Origin is accepted', async () => {
    const res = await request(app).post('/discovery/scan').set('Origin', 'http://localhost:5173');
    expect(res.status).toBe(202);
  });
  test('wrong method on a known route -> 405 with Allow', async () => {
    const res = await request(app).post('/discovery/status');
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET');
    const res2 = await request(app).get('/discovery/scan');
    expect(res2.status).toBe(405);
    expect(res2.headers.allow).toBe('POST');
  });
  test('anything else is 404 and never forwarded (not a general proxy)', async () => {
    const before = fake.seen.length;
    for (const p of ['/discovery/', '/discovery/health', '/discovery/api/status', '/discovery/status/extra']) {
      expect((await request(app).get(p)).status).toBe(404);
    }
    expect(fake.seen.length).toBe(before);
  });
  test('path traversal attempts never reach the upstream', async () => {
    const before = fake.seen.length;
    const status = await new Promise((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        http.get({ host: '127.0.0.1', port: srv.address().port, path: '/discovery/status/../../api/status' }, (r) => {
          r.resume(); r.on('end', () => { srv.close(); resolve(r.statusCode); });
        }).on('error', reject);
      });
    });
    expect([404, 400]).toContain(status);
    expect(fake.seen.length).toBe(before);
  });
});

describe('discovery service not running', () => {
  test('502 with a helpful message', async () => {
    const res = await request(loadApp({ DISCOVERY_URL: 'http://127.0.0.1:1' })).get('/discovery/status');
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/not running/);
    delete process.env.DISCOVERY_URL;
  });
});
