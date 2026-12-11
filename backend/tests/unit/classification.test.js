const { classify, isFailure } = require('../../src/modules/metrics/classification');

describe('classify', () => {
  test('2xx -> success', () => expect(classify(200, false)).toBe('success'));
  test('204 -> success', () => expect(classify(204, false)).toBe('success'));
  test('404 -> 4xx', () => expect(classify(404, false)).toBe('4xx'));
  test('500 -> 5xx', () => expect(classify(500, false)).toBe('5xx'));
  test('timedOut flag -> timeout regardless of status', () => expect(classify(200, true)).toBe('timeout'));
  test('no status code and no timedOut flag -> timeout', () => expect(classify(null, false)).toBe('timeout'));
  test('301 redirect -> success', () => expect(classify(301, false)).toBe('success'));
  test('302 redirect -> success', () => expect(classify(302, false)).toBe('success'));
  test('304 not modified -> success', () => expect(classify(304, false)).toBe('success'));
  test('unexpected 3xx (e.g. 307) -> 4xx bucket', () => expect(classify(307, false)).toBe('4xx'));
});

describe('isFailure', () => {
  test('success is not a failure', () => expect(isFailure('success')).toBe(false));
  test('4xx is a failure', () => expect(isFailure('4xx')).toBe(true));
  test('5xx is a failure', () => expect(isFailure('5xx')).toBe(true));
  test('timeout is a failure', () => expect(isFailure('timeout')).toBe(true));
});
