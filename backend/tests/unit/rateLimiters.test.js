const express = require('express');
const request = require('supertest');
const { factory } = require('../../src/middleware/rateLimiters');

// factory() builds a real limiter regardless of NODE_ENV (see rateLimiters.js comments),
// which is what lets this test exercise actual limiting behaviour under Jest (NODE_ENV=test).
describe('rate limiter (OWASP API4: Unrestricted Resource Consumption)', () => {
  function buildApp(limit) {
    const app = express();
    app.use(factory({ windowMs: 60 * 1000, limit }));
    app.get('/', (req, res) => res.json({ ok: true }));
    return app;
  }

  test('allows requests under the limit', async () => {
    const app = buildApp(3);
    for (let i = 0; i < 3; i++) {
      const res = await request(app).get('/');
      expect(res.status).toBe(200);
    }
  });

  test('rejects requests once the limit is exceeded', async () => {
    const app = buildApp(3);
    for (let i = 0; i < 3; i++) {
      await request(app).get('/');
    }
    const res = await request(app).get('/');
    expect(res.status).toBe(429);
  });
});
