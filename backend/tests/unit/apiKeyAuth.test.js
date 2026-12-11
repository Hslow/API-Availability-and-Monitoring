describe('apiKeyAuth', () => {
  afterEach(() => {
    jest.resetModules();
    delete process.env.API_KEY;
  });

  test('is a no-op (calls next) when API_KEY is not configured', () => {
    delete process.env.API_KEY;
    jest.resetModules();
    const apiKeyAuth = require('../../src/middleware/apiKeyAuth');
    const next = jest.fn();
    const req = { get: () => undefined };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    apiKeyAuth(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('rejects requests missing the header when API_KEY is configured', () => {
    process.env.API_KEY = 'secret123';
    jest.resetModules();
    const apiKeyAuth = require('../../src/middleware/apiKeyAuth');
    const next = jest.fn();
    const req = { get: () => undefined };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    apiKeyAuth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects requests with the wrong key', () => {
    process.env.API_KEY = 'secret123';
    jest.resetModules();
    const apiKeyAuth = require('../../src/middleware/apiKeyAuth');
    const next = jest.fn();
    const req = { get: () => 'wrong-key' };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    apiKeyAuth(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('allows requests with the correct key', () => {
    process.env.API_KEY = 'secret123';
    jest.resetModules();
    const apiKeyAuth = require('../../src/middleware/apiKeyAuth');
    const next = jest.fn();
    const req = { get: () => 'secret123' };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    apiKeyAuth(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
