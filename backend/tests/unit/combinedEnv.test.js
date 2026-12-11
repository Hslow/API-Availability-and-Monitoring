function loadEnv(vars) {
  jest.resetModules();
  jest.doMock('dotenv', () => ({ config: () => {} }));
  for (const k of ['HOST', 'DISCOVERY_URL', 'ALLOW_LOOPBACK_TARGETS']) delete process.env[k];
  Object.assign(process.env, vars);
  return require('../../src/config/env');
}
afterEach(() => { for (const k of ['HOST', 'DISCOVERY_URL', 'ALLOW_LOOPBACK_TARGETS']) delete process.env[k]; });

test('defaults: all interfaces, no discovery, loopback targets off', () => {
  const env = loadEnv({});
  expect(env.host).toBe('');
  expect(env.discoveryUrl).toBe('');
  expect(env.allowLoopbackTargets).toBe(false);
});
test('reads HOST, DISCOVERY_URL and ALLOW_LOOPBACK_TARGETS', () => {
  const env = loadEnv({ HOST: ' 127.0.0.1 ', DISCOVERY_URL: 'http://127.0.0.1:4100', ALLOW_LOOPBACK_TARGETS: 'true' });
  expect(env.host).toBe('127.0.0.1');
  expect(env.discoveryUrl).toBe('http://127.0.0.1:4100');
  expect(env.allowLoopbackTargets).toBe(true);
});
test('ALLOW_LOOPBACK_TARGETS is true only for the exact string "true"', () => {
  expect(loadEnv({ ALLOW_LOOPBACK_TARGETS: '1' }).allowLoopbackTargets).toBe(false);
  expect(loadEnv({ ALLOW_LOOPBACK_TARGETS: 'TRUE' }).allowLoopbackTargets).toBe(false);
});
