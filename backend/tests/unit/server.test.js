jest.mock('../../src/app', () => ({ listen: jest.fn() }));
jest.mock('../../src/modules/healthcheck/scheduler', () => ({
  initializeScheduler: jest.fn().mockResolvedValue(undefined),
  stopScheduler: jest.fn(),
}));
jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  end: jest.fn().mockResolvedValue(undefined),
}));

// load fresh server module
function freshServer() {
  jest.resetModules();
  const app = require('../../src/app');
  const scheduler = require('../../src/modules/healthcheck/scheduler');
  const pool = require('../../src/config/db');
  const server = require('../../src/server');
  return { app, scheduler, pool, server };
}

describe('server.checkCredentials', () => {
  const originalEnv = process.env.NODE_ENV;
  const originalPassword = process.env.DB_PASSWORD;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    process.env.DB_PASSWORD = originalPassword;
  });

  test('throws in production with a placeholder password', () => {
    process.env.NODE_ENV = 'production';
    process.env.DB_PASSWORD = 'change_me';
    const { server } = freshServer();
    expect(() => server.checkCredentials()).toThrow(/DB_PASSWORD/);
  });

  test('only warns (does not throw) in development with a placeholder password', () => {
    process.env.NODE_ENV = 'development';
    process.env.DB_PASSWORD = '';
    const { server } = freshServer();
    expect(() => server.checkCredentials()).not.toThrow();
  });

  test('does not throw in production with a real password', () => {
    process.env.NODE_ENV = 'production';
    process.env.DB_PASSWORD = 'a-real-secret';
    const { server } = freshServer();
    expect(() => server.checkCredentials()).not.toThrow();
  });
});

describe('server.checkDatabaseConnection', () => {
  test('resolves when the database responds', async () => {
    const { server, pool } = freshServer();
    pool.query.mockResolvedValueOnce([[{ 1: 1 }]]);
    await expect(server.checkDatabaseConnection()).resolves.toBeUndefined();
  });

  test('rejects with an actionable message when the database is unreachable', async () => {
    const { server, pool } = freshServer();
    pool.query.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    await expect(server.checkDatabaseConnection()).rejects.toThrow(/Cannot reach MySQL/);
  });
});

describe('server.gracefulShutdown', () => {
  // restore mocks
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // shutdown on fatal error
  test('stops the scheduler, closes the HTTP server, then closes the DB pool, in order', async () => {
    const { server, app, scheduler, pool } = freshServer();
    const mockHttpServer = { close: jest.fn((cb) => cb()) };
    app.listen.mockReturnValue(mockHttpServer);

    const order = [];
    scheduler.stopScheduler.mockImplementation(() => order.push('scheduler'));
    mockHttpServer.close.mockImplementation((cb) => {
      order.push('http');
      cb();
    });
    pool.end.mockImplementation(() => {
      order.push('db');
      return Promise.resolve();
    });

    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    await server.start();
    await server.gracefulShutdown('SIGTERM', 0);

    expect(order).toEqual(['scheduler', 'http', 'db']);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  test('is idempotent - calling it twice only shuts down once', async () => {
    const { server, app, scheduler } = freshServer();
    app.listen.mockReturnValue({ close: jest.fn((cb) => cb()) });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

    await server.start();
    await server.gracefulShutdown('SIGTERM', 0);
    await server.gracefulShutdown('SIGTERM', 0);

    expect(scheduler.stopScheduler).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
  });

  test('still exits non-zero if closing the DB pool fails', async () => {
    const { server, app, pool } = freshServer();
    app.listen.mockReturnValue({ close: jest.fn((cb) => cb()) });
    pool.end.mockRejectedValueOnce(new Error('pool close failed'));
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

    await server.start();
    await server.gracefulShutdown('uncaughtException', 1);

    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe('server.start HOST binding (combined product)', () => {
  afterEach(() => { delete process.env.HOST; });

  test('binds to HOST when set (e.g. 127.0.0.1 = this computer only)', async () => {
    process.env.HOST = '127.0.0.1';
    const { server, app } = freshServer();
    app.listen.mockReturnValue({});
    await server.start();
    expect(app.listen).toHaveBeenCalledWith(expect.any(Number), '127.0.0.1', expect.any(Function));
  });

  test('without HOST it behaves exactly as before (all interfaces)', async () => {
    delete process.env.HOST;
    const { server, app } = freshServer();
    app.listen.mockReturnValue({});
    await server.start();
    expect(app.listen).toHaveBeenCalledWith(expect.any(Number), expect.any(Function));
  });
});
