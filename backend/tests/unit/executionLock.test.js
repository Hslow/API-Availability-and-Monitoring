const lock = require('../../src/modules/healthcheck/executionLock');

describe('executionLock', () => {
  afterEach(() => lock.releaseLock(1));

  test('acquires the lock when free', () => {
    expect(lock.acquireLock(1)).toBe(true);
    expect(lock.isLocked(1)).toBe(true);
  });

  test('fails to acquire when already locked (prevents overlapping checks)', () => {
    lock.acquireLock(1);
    expect(lock.acquireLock(1)).toBe(false);
  });

  test('releasing allows reacquisition', () => {
    lock.acquireLock(1);
    lock.releaseLock(1);
    expect(lock.acquireLock(1)).toBe(true);
  });

  test('locks are independent per endpoint', () => {
    expect(lock.acquireLock(1)).toBe(true);
    expect(lock.acquireLock(2)).toBe(true);
    lock.releaseLock(2);
  });
});
