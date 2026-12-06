import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class SsrfValidationError extends Error {
  readonly code = 'SSRF_BLOCKED';

  constructor(message: string) {
    super(message);
    this.name = 'SsrfValidationError';
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
  '::',
  '::1',
]);

function isBlockedIpv4Tuple(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;

  // 0.0.0.0/8 (Current network / unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & Cloud Metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && octets[2] === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && octets[2] === 2) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 & 203.0.113.0/24 (TEST-NET-2/3)
  if (a === 198 && b === 51 && octets[2] === 100) return true;
  if (a === 203 && b === 0 && octets[2] === 113) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
  if (a >= 224) return true;

  return false;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  const zoneIdx = rawIp.indexOf('%');
  const ip = zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp;
  if (!ip.includes(':')) return null;

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segStr: string): number[] | null => {
    if (!segStr) return [];
    const tokens = segStr.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes('.')) {
        // Dotted-quad embedded IPv4 must be last token
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(token);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const parsed = parseSegmentList(doubleColonParts[0]);
    return parsed && parsed.length === 8 ? parsed : null;
  }

  const left = parseSegmentList(doubleColonParts[0]);
  const right = parseSegmentList(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4Octets(high: number, low: number): [number, number, number, number] {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const stripped = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!stripped) return true;

  const v4 = parseIpv4Octets(stripped);
  if (v4) {
    return isBlockedIpv4Tuple(v4);
  }

  const h = parseIpv6Hextets(stripped);
  if (!h) {
    return true;
  }

  const allZeroPrefix =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;

  // Unspecified (::) and Loopback (::1)
  if (allZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96) — covers [::ffff:127.0.0.1] and [::ffff:7f00:1]
  if (allZeroPrefix && h[5] === 0xffff) {
    return isBlockedIpv4Tuple(hextetsToIpv4Octets(h[6], h[7]));
  }

  // IPv4-compatible IPv6 (::/96)
  if (allZeroPrefix && h[5] === 0 && (h[6] !== 0 || h[7] > 1)) {
    return isBlockedIpv4Tuple(hextetsToIpv4Octets(h[6], h[7]));
  }

  // NAT64 well-known prefix (64:ff9b::/96)
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0
  ) {
    return isBlockedIpv4Tuple(hextetsToIpv4Octets(h[6], h[7]));
  }

  // Unique local IPv6 (fc00::/7)
  if ((h[0] & 0xfe00) === 0xfc00) return true;

  // Link-local IPv6 (fe80::/10)
  if ((h[0] & 0xffc0) === 0xfe80) return true;

  // Multicast (ff00::/8)
  if ((h[0] & 0xff00) === 0xff00) return true;

  // 6to4 (2002::/16) embedding private IPv4
  if (h[0] === 0x2002) {
    return isBlockedIpv4Tuple(hextetsToIpv4Octets(h[1], h[2]));
  }

  // Documentation prefix (2001:db8::/32)
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

  return false;
}

export function isBlockedProviderHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!lower) return true;
  if (BLOCKED_HOSTNAMES.has(lower)) return true;

  if (
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localdomain')
  ) {
    return true;
  }

  // Single-label internal hostnames (without dot or IPv6 colons)
  if (!lower.includes('.') && !lower.includes(':')) {
    return true;
  }

  if (isIP(lower) !== 0 || lower.includes(':')) {
    return isBlockedIpAddress(lower);
  }

  return false;
}

export function validatePublicProviderUrl(
  rawUrl: string,
  options?: { allowPrivateUrlsForTest?: boolean },
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfValidationError(
      'Base URL must be a valid online HTTPS URL (e.g. https://api.openai.com/v1).',
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError(
      'Provider URLs must not embed credentials in userinfo (@). Use encrypted API key fields instead.',
    );
  }

  const allowPrivate = Boolean(options?.allowPrivateUrlsForTest);
  if (!allowPrivate && parsed.protocol !== 'https:') {
    throw new SsrfValidationError(
      'Only online HTTPS endpoints are permitted for external cloud providers.',
    );
  }

  if (allowPrivate && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfValidationError('Unsupported URL protocol for provider endpoint.');
  }

  if (!allowPrivate && isBlockedProviderHostname(parsed.hostname)) {
    throw new SsrfValidationError(
      'Localhost, loopback, link-local, metadata, and private network endpoints are blocked for security.',
    );
  }

  return parsed;
}

export type DnsLookupAllFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookupAll: DnsLookupAllFn = async (hostname: string) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Resolves DNS right before outbound fetch to defeat DNS rebinding and wildcard
 * private-IP domains (e.g. 127.0.0.1.nip.io).
 */
export async function assertResolvedPublicHostname(
  rawUrl: string,
  options?: {
    allowPrivateUrlsForTest?: boolean;
    lookupFn?: DnsLookupAllFn;
  },
): Promise<void> {
  const parsed = validatePublicProviderUrl(rawUrl, options);
  if (options?.allowPrivateUrlsForTest) return;

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareHost) !== 0) {
    if (isBlockedIpAddress(bareHost)) {
      throw new SsrfValidationError(
        'Blocked private or loopback IP literal in outbound provider URL.',
      );
    }
    return;
  }

  const lookupFn = options?.lookupFn ?? defaultDnsLookupAll;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(bareHost);
  } catch {
    throw new SsrfValidationError(
      `Unable to resolve external provider hostname "${bareHost}".`,
    );
  }

  if (!records || records.length === 0) {
    throw new SsrfValidationError(
      `External provider hostname "${bareHost}" resolved to no IP addresses.`,
    );
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new SsrfValidationError(
        `Blocked outbound connection: "${bareHost}" resolved to a private, loopback, or link-local address.`,
      );
    }
  }
}
