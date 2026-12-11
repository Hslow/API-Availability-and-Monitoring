const dns = require('dns').promises;

jest.mock('dns', () => ({
  promises: { lookup: jest.fn() },
}));

const { assertSafeTarget, isBlockedIp } = require('../../src/modules/healthcheck/ssrfGuard');

describe('isBlockedIp', () => {
  test.each([
    ['127.0.0.1', true, 'loopback'],
    ['10.0.0.5', true, 'RFC1918 10/8'],
    ['172.16.0.1', true, 'RFC1918 172.16/12'],
    ['192.168.1.1', true, 'RFC1918 192.168/16'],
    ['169.254.169.254', true, 'cloud metadata / link-local'],
    ['100.64.0.1', true, 'CGNAT'],
    ['0.0.0.0', true, 'this network'],
    ['224.0.0.1', true, 'multicast'],
    ['8.8.8.8', false, 'public DNS'],
    ['1.1.1.1', false, 'public DNS'],
    ['93.184.216.34', false, 'public IP'],
    ['::1', true, 'IPv6 loopback'],
    ['fc00::1', true, 'IPv6 unique-local'],
    ['fe80::1', true, 'IPv6 link-local'],
    ['2001:4860:4860::8888', false, 'public IPv6 (Google DNS)'],
  ])('%s -> blocked=%s (%s)', (ip, expected) => {
    expect(isBlockedIp(ip)).toBe(expected);
  });
});

describe('isBlockedIp - bypass regressions found in the second security pass', () => {
  test('bracketed IPv6 loopback is blocked (previously bypassed the guard entirely)', () => {
    // net.isIP/isIPv6 don't recognise the bracketed form URL.hostname returns for a
    // literal IPv6 host - assertSafeTarget strips brackets before calling isBlockedIp,
    // so this tests the bare (already-stripped) form, matching that contract.
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('fe80::1')).toBe(true);
  });

  test('IPv4-mapped IPv6 in hex-group form is blocked (previous regex only matched dotted form)', () => {
    expect(isBlockedIp('::ffff:a9fe:a9fe')).toBe(true); // 169.254.169.254 in hex groups
    expect(isBlockedIp('::ffff:169.254.169.254')).toBe(true); // same address, dotted form
  });

  test('a public IPv4-mapped IPv6 address is not blocked', () => {
    expect(isBlockedIp('::ffff:8.8.8.8')).toBe(false);
  });

  test('a public IPv6 address is not blocked', () => {
    expect(isBlockedIp('2001:4860:4860::8888')).toBe(false);
  });
});

describe('assertSafeTarget', () => {
  test('rejects a bracketed IPv6 loopback literal end to end', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://[::1]/')).rejects.toThrow(/private\/reserved/);
  });

  test('rejects a bracketed IPv6 unique-local literal end to end', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://[fc00::1]/')).rejects.toThrow(/private\/reserved/);
  });

  test('allows a bracketed public IPv6 literal end to end', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://[2001:4860:4860::8888]/')).resolves.toBeUndefined();
  });

  test('rejects an obfuscated decimal-integer form of a loopback address', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://2130706433/')).rejects.toThrow(/private\/reserved/);
  });

  test('rejects an obfuscated hex form of a loopback address', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://0x7f000001/')).rejects.toThrow(/private\/reserved/);
  });

  const OLD_ENV = process.env.ALLOW_PRIVATE_TARGETS;
  afterEach(() => {
    process.env.ALLOW_PRIVATE_TARGETS = OLD_ENV;
    jest.clearAllMocks();
  });

  test('rejects a literal private IP with no DNS lookup needed', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://127.0.0.1:6379/')).rejects.toThrow(/private\/reserved/);
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  test('rejects a hostname that resolves to a private address', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    dns.lookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    await expect(assertSafeTarget('http://internal.example.com/')).rejects.toThrow(/resolves to/);
  });

  test('allows a hostname that resolves to a public address', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    dns.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);
    await expect(assertSafeTarget('https://api.example.com/')).resolves.toBeUndefined();
  });

  test('allows a public literal IP', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('http://8.8.8.8/')).resolves.toBeUndefined();
  });

  test('does not block on a DNS lookup failure - execution time will classify it as timeout instead', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    dns.lookup.mockRejectedValueOnce(new Error('ENOTFOUND'));
    await expect(assertSafeTarget('https://this-does-not-resolve.invalid/')).resolves.toBeUndefined();
  });

  test('ALLOW_PRIVATE_TARGETS=true disables the check entirely', async () => {
    process.env.ALLOW_PRIVATE_TARGETS = 'true';
    await expect(assertSafeTarget('http://127.0.0.1/')).resolves.toBeUndefined();
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  test('rejects an unparseable URL', async () => {
    delete process.env.ALLOW_PRIVATE_TARGETS;
    await expect(assertSafeTarget('not a url')).rejects.toThrow(/could not be parsed/);
  });
});
