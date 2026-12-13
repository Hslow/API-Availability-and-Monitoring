const dns = require('dns').promises;
const net = require('net');

// SSRF protection
const blockList = new net.BlockList();

// blocked IPv4 ranges
[
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // RFC1918
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16],
  ['172.16.0.0', 12], // RFC1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.168.0.0', 16], // RFC1918
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved
].forEach(([base, prefix]) => blockList.addSubnet(base, prefix, 'ipv4'));

// blocked IPv6 ranges
[
  ['::1', 128], // loopback
  ['::', 128], // unspecified
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
].forEach(([base, prefix]) => blockList.addSubnet(base, prefix, 'ipv6'));

// loopback ranges
const loopbackList = new net.BlockList();
loopbackList.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackList.addAddress('::1', 'ipv6');

function isLoopbackIp(ip) {
  if (net.isIPv4(ip)) return loopbackList.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return loopbackList.check(ip, 'ipv6');
  return false;
}

function isBlockedByPolicy(ip) {
  if (process.env.ALLOW_LOOPBACK_TARGETS === 'true' && isLoopbackIp(ip)) return false;
  return isBlockedIp(ip);
}

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) return blockList.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return blockList.check(ip, 'ipv6');
  return true;
}

// check target URL
async function assertSafeTarget(urlString) {
  if (process.env.ALLOW_PRIVATE_TARGETS === 'true') return;

  let hostname;
  try {
    hostname = new URL(urlString).hostname;
  } catch {
    throw new SsrfValidationError('URL could not be parsed');
  }

  // strip IPv6 brackets
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }

  // literal IP address
  if (net.isIP(hostname)) {
    if (isBlockedByPolicy(hostname)) {
      throw new SsrfValidationError(`Target address ${hostname} is in a private/reserved range and cannot be monitored`);
    }
    return;
  }

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    // DNS failure
    return;
  }

  const blocked = addresses.find((a) => isBlockedByPolicy(a.address));
  if (blocked) {
    throw new SsrfValidationError(
      `Hostname "${hostname}" resolves to ${blocked.address}, a private/reserved address, and cannot be monitored`
    );
  }
}

class SsrfValidationError extends Error {}

module.exports = { assertSafeTarget, isBlockedIp, isLoopbackIp, SsrfValidationError };
