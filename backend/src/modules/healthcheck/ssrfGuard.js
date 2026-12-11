const dns = require('dns').promises;
const net = require('net');

// --- SSRF protection (OWASP API7:2023) -------------------------------------
//
// The system's core function is to accept a user-supplied URL and make outbound HTTP
// requests to it, forever, on an automated schedule. With no restriction, that is a
// fully general SSRF primitive: a registered endpoint could point at the Docker-internal
// MySQL service (mysql:3306), a service bound only to localhost on the host, or - if
// deployed on a cloud VM - the instance metadata endpoint (169.254.169.254), which
// commonly discloses credentials. This is a real gap the thesis's "trusted network"
// framing (Section 1.6.2.2) doesn't fully cover: the network can be trusted while the
// set of URLs a user can register is still worth restricting, since a compromised or
// careless client can point the monitor anywhere the container itself can reach.
//
// Blocked by default: loopback, RFC1918 private ranges, link-local (incl. the cloud
// metadata address), unique-local/link-local IPv6, multicast, and other reserved ranges.
// Teams that intentionally monitor internal-only APIs can opt out entirely via
// ALLOW_PRIVATE_TARGETS=true (Section 1.6.1: the target user is a small team monitoring
// its own infrastructure, which may legitimately be on a private network).

// Third revision of this block list, after finding real bugs in the first two attempts
// at hand-rolled CIDR math (see git history / the audit notes for this pass): a bracket-
// handling bug that let every bracketed IPv6 literal - including plain http://[::1]/ -
// bypass the guard entirely, and a regex for IPv4-mapped IPv6 addresses that only matched
// the dotted-decimal form (::ffff:169.254.169.254) and missed the hex-group form
// (::ffff:a9fe:a9fe) that URL normalisation can produce. Both classes of bug are exactly
// what Node's own net.BlockList exists to get right: it is maintained by Node core,
// understands IPv4/IPv6 family correctly, and - verified empirically - correctly treats
// an IPv4-mapped IPv6 address as equivalent to its IPv4 form in EITHER hex-group or
// dotted-decimal notation, without needing a separate blanket ::ffff::/96 rule (which
// would incorrectly also block public IPv4-mapped addresses). Preferring a built-in,
// purpose-built primitive here over more hand-written range checks that a third bug could
// easily hide in again.
const blockList = new net.BlockList();

// RFC1918 / loopback / link-local / reserved IPv4 ranges (also matches IPv4 addresses
// reached via their IPv4-mapped IPv6 form, e.g. ::ffff:169.254.169.254 - see above)
[
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // RFC1918
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (includes cloud metadata: 169.254.169.254)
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

// Loopback / unique-local / link-local / multicast IPv6 ranges
[
  ['::1', 128], // loopback
  ['::', 128], // unspecified
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
].forEach(([base, prefix]) => blockList.addSubnet(base, prefix, 'ipv6'));

// Combined-product opt-in (ALLOW_LOOPBACK_TARGETS=true): lets the operator monitor services on
// THIS computer only. It is deliberately narrower than ALLOW_PRIVATE_TARGETS: only 127.0.0.0/8 and
// ::1 are exempted, so LAN ranges and the cloud-metadata address 169.254.169.254 stay blocked.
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
  return true; // unrecognised format - fail closed
}

/**
 * Resolves the hostname in `url` and checks every resolved address against the block
 * list. Throws a descriptive error if the target (or any address it resolves to) is
 * disallowed. No-op if ALLOW_PRIVATE_TARGETS=true.
 */
async function assertSafeTarget(urlString) {
  if (process.env.ALLOW_PRIVATE_TARGETS === 'true') return;

  let hostname;
  try {
    hostname = new URL(urlString).hostname;
  } catch {
    throw new SsrfValidationError('URL could not be parsed');
  }

  // Second security-pass finding, critical: for a literal IPv6 host, WHATWG URL's
  // `.hostname` includes the surrounding brackets (e.g. "[::1]"), but net.isIP/isIPv6
  // do not recognise the bracketed form - they return false for it. That made
  // net.isIP(hostname) below skip the direct-IP fast path entirely for every bracketed
  // IPv6 literal, falling through to a DNS lookup on the literal string "[::1]", which
  // fails (not a resolvable hostname) and hit the fail-OPEN "let registration succeed"
  // branch further down. Net effect verified empirically: http://[::1]/ and
  // http://[fc00::1]/ were both being let straight through - a complete bypass of the
  // SSRF guard for every IPv6 literal target, not merely a missed edge case. Stripping
  // the brackets here restores the intended behaviour for both public and private IPv6
  // literals.
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }

  // A literal IP in the URL - check it directly, no DNS lookup needed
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
    // DNS failure here isn't a security issue - it will simply fail as a health check
    // (classified as timeout) later. Let registration succeed; execution time re-checks.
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
