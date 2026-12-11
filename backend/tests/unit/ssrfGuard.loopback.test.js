// Combined product: ALLOW_LOOPBACK_TARGETS opens 127.0.0.0/8 and ::1 ONLY.
jest.mock('dns', () => ({ promises: { lookup: jest.fn() } }));
const dns = require('dns').promises;
const { assertSafeTarget, isLoopbackIp } = require('../../src/modules/healthcheck/ssrfGuard');

afterEach(() => { delete process.env.ALLOW_LOOPBACK_TARGETS; delete process.env.ALLOW_PRIVATE_TARGETS; jest.clearAllMocks(); });

describe('isLoopbackIp', () => {
  test.each([
    ['127.0.0.1', true], ['127.9.9.9', true], ['::1', true],
    ['10.0.0.1', false], ['192.168.1.1', false], ['169.254.169.254', false], ['8.8.8.8', false], ['::2', false], ['fc00::1', false], ['junk', false],
  ])('%s -> %s', (ip, expected) => expect(isLoopbackIp(ip)).toBe(expected));
});

describe('default (opt-in off): loopback stays blocked', () => {
  test.each(['http://127.0.0.1:3000/', 'http://[::1]:3000/'])('%s rejected', async (u) => {
    await expect(assertSafeTarget(u)).rejects.toThrow(/private\/reserved/);
  });
  test('localhost rejected via DNS', async () => {
    dns.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(assertSafeTarget('http://localhost:3000/')).rejects.toThrow(/resolves to/);
  });
});

describe('ALLOW_LOOPBACK_TARGETS=true', () => {
  beforeEach(() => { process.env.ALLOW_LOOPBACK_TARGETS = 'true'; });
  test.each(['http://127.0.0.1:3000/', 'http://127.5.5.5/', 'http://[::1]:3000/'])('%s allowed', async (u) => {
    await expect(assertSafeTarget(u)).resolves.toBeUndefined();
  });
  test('localhost resolving only to loopback is allowed', async () => {
    dns.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]);
    await expect(assertSafeTarget('http://localhost:3000/')).resolves.toBeUndefined();
  });
  test.each([
    'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://192.168.0.10/', 'http://172.16.0.1/', 'http://[fc00::1]/', 'http://0.0.0.0/',
  ])('%s is STILL blocked', async (u) => {
    await expect(assertSafeTarget(u)).rejects.toThrow(/private\/reserved/);
  });
  test('a hostname that resolves to loopback AND a LAN address is blocked', async () => {
    dns.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }, { address: '192.168.1.9', family: 4 }]);
    await expect(assertSafeTarget('http://sneaky.example/')).rejects.toThrow(/192\.168\.1\.9/);
  });
  test('IPv4-mapped metadata address is still blocked', async () => {
    await expect(assertSafeTarget('http://[::ffff:169.254.169.254]/')).rejects.toThrow();
  });
});
