import { ApiError } from "./errors.ts";
import { resolveDnsIps } from "./runtime.ts";

export interface SsrfOptions {
  /**
   * Strictly for local automated tests: allows connecting only to exact
   * `host:port` origins (e.g. `127.0.0.1:18080`) of the test HTTP server.
   * Never populated from environment variables or HTTP input.
   */
  allowedTestOrigins?: ReadonlySet<string>;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
];

/**
 * Parse a dotted-quad IPv4 address into a 32-bit unsigned integer, or null if not IPv4.
 */
export function parseIPv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

/**
 * Returns true if an IPv4 address belongs to loopback, RFC1918 private,
 * link-local / cloud metadata, CGNAT, multicast, or reserved space.
 */
export function isBlockedIPv4(ip: string): boolean {
  const n = parseIPv4(ip);
  if (n === null) return false;

  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast

  return false;
}

/**
 * Expand an IPv6 address (with optional embedded IPv4) into 8 x 16-bit groups, or null.
 */
export function parseIPv6(raw: string): number[] | null {
  let ip = raw.toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!ip.includes(":")) return null;

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parseHalf = (s: string): number[] | null => {
    if (!s) return [];
    const parts = s.split(":");
    const nums: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      nums.push(parseInt(p, 16));
    }
    return nums;
  };

  const left = parseHalf(halves[0]);
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseHalf(halves[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Returns true if an IPv6 address belongs to loopback, unspecified, ULA (fc00::/7),
 * link-local (fe80::/10), multicast, or embeds a blocked IPv4 address.
 */
export function isBlockedIPv6(ip: string): boolean {
  const g = parseIPv6(ip);
  if (!g) return false;

  const isAllZero = g.every((x) => x === 0);
  if (isAllZero) return true; // :: (unspecified)

  const isLoopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
  if (isLoopback) return true; // ::1

  // IPv4-mapped ::ffff:0:0/96
  if (
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 &&
    g[5] === 0xffff
  ) {
    const v4 = `${g[6] >>> 8}.${g[6] & 0xff}.${g[7] >>> 8}.${g[7] & 0xff}`;
    return isBlockedIPv4(v4);
  }

  // NAT64 well-known prefix 64:ff9b::/96
  if (
    g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 &&
    g[4] === 0 && g[5] === 0
  ) {
    const v4 = `${g[6] >>> 8}.${g[6] & 0xff}.${g[7] >>> 8}.${g[7] & 0xff}`;
    return isBlockedIPv4(v4);
  }

  // Unique local addresses fc00::/7 (fc00..fdff)
  if ((g[0] & 0xfe00) === 0xfc00) return true;

  // Link-local fe80::/10 (fe80..febf)
  if ((g[0] & 0xffc0) === 0xfe80) return true;

  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;

  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;

  // Documentation 2001:db8::/32
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

  return false;
}

export function isBlockedIp(ip: string): boolean {
  if (parseIPv4(ip) !== null) return isBlockedIPv4(ip);
  if (parseIPv6(ip) !== null) return isBlockedIPv6(ip);
  return false;
}

/**
 * Validates that a URL is safe to fetch (http/https only, non-internal hostname/IP,
 * and DNS records resolve exclusively to public IPs to mitigate DNS rebinding).
 */
export async function assertSafeUrl(
  rawUrl: string,
  options: SsrfOptions = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError("INVALID_INPUT", 400, `Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError(
      "SSRF_BLOCKED",
      403,
      `Disallowed URL scheme "${parsed.protocol}". Only http: and https: are permitted.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new ApiError(
      "SSRF_BLOCKED",
      403,
      "URLs with embedded credentials are not permitted.",
    );
  }

  // Exact origin allowlist strictly for local automated tests.
  if (options.allowedTestOrigins?.has(parsed.host)) {
    return parsed;
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const bareHost = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;

  if (!bareHost) {
    throw new ApiError("INVALID_INPUT", 400, "URL must include a hostname.");
  }

  if (
    BLOCKED_HOSTNAMES.has(bareHost) ||
    BLOCKED_SUFFIXES.some((s) => bareHost.endsWith(s))
  ) {
    throw new ApiError(
      "SSRF_BLOCKED",
      403,
      `Access to internal or reserved host "${bareHost}" is blocked.`,
    );
  }

  // Literal IP check
  if (parseIPv4(bareHost) !== null || parseIPv6(bareHost) !== null) {
    if (isBlockedIp(bareHost)) {
      throw new ApiError(
        "SSRF_BLOCKED",
        403,
        `Access to private, loopback, or reserved IP "${bareHost}" is blocked.`,
      );
    }
    return parsed;
  }

  // DNS resolution check (A + AAAA) to block private IPs & DNS rebinding
  const resolvedIps: string[] = [];
  let dnsErrors = 0;

  const [v4Res, v6Res] = await Promise.allSettled([
    resolveDnsIps(bareHost, "A"),
    resolveDnsIps(bareHost, "AAAA"),
  ]);

  if (v4Res.status === "fulfilled") {
    resolvedIps.push(...v4Res.value);
  } else {
    dnsErrors++;
  }

  if (v6Res.status === "fulfilled") {
    resolvedIps.push(...v6Res.value);
  } else {
    dnsErrors++;
  }

  if (resolvedIps.length === 0) {
    throw new ApiError(
      "UPSTREAM_DNS_ERROR",
      502,
      `Failed to resolve DNS for host "${bareHost}".`,
      { host: bareHost, dns_queries_failed: dnsErrors },
    );
  }

  for (const ip of resolvedIps) {
    if (isBlockedIp(ip)) {
      throw new ApiError(
        "SSRF_BLOCKED",
        403,
        `Host "${bareHost}" resolved to blocked internal/reserved IP address.`,
      );
    }
  }

  return parsed;
}
