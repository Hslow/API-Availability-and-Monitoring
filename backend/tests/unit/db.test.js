// Integration bug fix coverage: the pool must read DATETIME values as UTC and pin every
// pooled connection's session time zone to UTC, otherwise API timestamps are shifted by the
// host machine's UTC offset (verified against a real MySQL 8 instance under TZ=Asia/Kuala_Lumpur).
jest.mock('mysql2/promise', () => ({ createPool: jest.fn() }));

describe('config/db pool configuration', () => {
  let createPool;
  let poolEvents;

  beforeEach(() => {
    jest.resetModules();
    poolEvents = {};
    createPool = require('mysql2/promise').createPool;
    createPool.mockReturnValue({ on: jest.fn((evt, fn) => { poolEvents[evt] = fn; }) });
    require('../../src/config/db');
  });

  test("reads DATETIME values as UTC (timezone: 'Z')", () => {
    expect(createPool).toHaveBeenCalledTimes(1);
    expect(createPool.mock.calls[0][0]).toMatchObject({ timezone: 'Z' });
  });

  test("pins each new connection's session time_zone to UTC", () => {
    expect(typeof poolEvents.connection).toBe('function');
    const connection = { query: jest.fn() };
    poolEvents.connection(connection);
    expect(connection.query).toHaveBeenCalledWith("SET time_zone = '+00:00'", expect.any(Function));
  });

  test('a failure to set the session time zone is logged, not thrown', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const connection = { query: jest.fn((sql, cb) => cb(new Error('boom'))) };
    expect(() => poolEvents.connection(connection)).not.toThrow();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  test('still registers the pool error listener (existing hardening)', () => {
    expect(typeof poolEvents.error).toBe('function');
  });
});
