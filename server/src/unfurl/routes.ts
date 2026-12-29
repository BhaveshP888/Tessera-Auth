import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  deriveFilenameOrNoteTitle,
  parseHtmlMetadata,
  type BackfillPageMetadata,
} from '@tessera/core';

const UNFURL_TIMEOUT_MS = 5_000;
const UNFURL_MAX_BYTES = 512 * 1024;
const UNFURL_MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const UnfurlRequestSchema = z.object({
  url: z.string().trim().min(1).max(2048),
});

export interface UnfurlRouteDeps {
  getAuthenticatedUser: (authHeader: string | undefined) => Promise<{ userId: string } | null>;
  enforceUserRateLimit: (
    bucket: string,
    userId: string,
    maxRequests: number,
    windowSeconds: number,
    reply: FastifyReply,
  ) => Promise<boolean>;
  /** Optional test seam overriding outbound HTML fetching. */
  fetchHtmlOverride?: (
    url: string,
  ) => Promise<{ finalUrl: string; contentType: string; html: string; statusCode: number }>;
}

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isBlockedIpv4(ip: string): boolean {
  const n = parseIpv4ToInt(ip);
  if (n === null) return true;
  const inCidr = (base: string, bits: number): boolean => {
    const b = parseIpv4ToInt(base);
    if (b === null) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  };
  return (
    inCidr('0.0.0.0', 8) ||
    inCidr('10.0.0.0', 8) ||
    inCidr('100.64.0.0', 10) ||
    inCidr('127.0.0.0', 8) ||
    inCidr('169.254.0.0', 16) ||
    inCidr('172.16.0.0', 12) ||
    inCidr('192.0.0.0', 24) ||
    inCidr('192.0.2.0', 24) ||
    inCidr('192.168.0.0', 16) ||
    inCidr('198.18.0.0', 15) ||
    inCidr('198.51.100.0', 24) ||
    inCidr('203.0.113.0', 24) ||
    inCidr('224.0.0.0', 4) ||
    inCidr('240.0.0.0', 4)
  );
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const trimmed = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = trimmed.indexOf('%');
  const ip = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed;
  const version = net.isIP(ip);
  if (version === 4) {
    return isBlockedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 (dotted form, e.g. ::ffff:127.0.0.1)
    if (ip.startsWith('::ffff:')) {
      const rest = ip.slice(7);
      if (net.isIP(rest) === 4) return isBlockedIpv4(rest);
      const hexParts = rest.split(':');
      if (hexParts.length === 2 && hexParts[0] && hexParts[1]) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isBlockedIpv4(ipv4);
        }
      }
      return true;
    }
    const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16);
    if (!Number.isFinite(firstHextet)) return true;
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast), 2001:db8::/32 (docs)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    if (ip.startsWith('2001:db8:') || ip.startsWith('2001:0db8:')) return true;
    return false;
  }
  return true;
}

export function validatePublicTargetUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return null;
  }
  if (net.isIP(hostname) !== 0 && isBlockedIpAddress(hostname)) {
    return null;
  }
  parsed.hash = '';
  return parsed;
}

export function safeDnsLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
): void {
  const wantsAll = Boolean(options?.all);
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (net.isIP(cleanHost) !== 0) {
    if (isBlockedIpAddress(cleanHost)) {
      callback(new Error('Blocked non-public IP address'), wantsAll ? [] : '');
      return;
    }
    const family = net.isIP(cleanHost);
    if (wantsAll) {
      callback(null, [{ address: cleanHost, family }]);
    } else {
      callback(null, cleanHost, family);
    }
    return;
  }

  dns.lookup(cleanHost, { all: true, verbatim: true }, (err, addresses) => {
    if (err || !addresses || addresses.length === 0) {
      callback(err ?? new Error('DNS lookup returned no addresses'), wantsAll ? [] : '');
      return;
    }
    for (const entry of addresses) {
      if (isBlockedIpAddress(entry.address)) {
        callback(new Error('Blocked non-public IP address'), wantsAll ? [] : '');
        return;
      }
    }
    if (wantsAll) {
      callback(null, addresses);
    } else {
      const chosen = addresses[0]!;
      callback(null, chosen.address, chosen.family);
    }
  });
}

async function fetchBoundedHtmlOnce(
  target: URL,
  deadlineMs: number,
): Promise<
  | { kind: 'redirect'; location: string }
  | { kind: 'ok'; contentType: string; html: string; statusCode: number }
> {
  const remainingMs = Math.max(200, deadlineMs - Date.now());
  const transport = target.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: 'GET',
        timeout: remainingMs,
        lookup: safeDnsLookup,
        headers: {
          'User-Agent': 'TesseraMetadataPreview/1.0 (+https://tesserabm.pages.dev)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          // Avoid compressed responses so the 512 KB cap cannot be bypassed by zip bombs.
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : '';
        if (REDIRECT_STATUSES.has(statusCode) && location) {
          res.resume();
          resolve({ kind: 'redirect', location });
          return;
        }

        const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
        if (
          statusCode < 200 ||
          statusCode >= 300 ||
          (contentType &&
            !contentType.includes('text/html') &&
            !contentType.includes('application/xhtml+xml'))
        ) {
          res.resume();
          resolve({ kind: 'ok', contentType, html: '', statusCode });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let finished = false;

        const done = () => {
          if (finished) return;
          finished = true;
          const html = Buffer.concat(chunks).toString('utf-8');
          resolve({ kind: 'ok', contentType, html, statusCode });
        };

        res.on('data', (chunk: Buffer) => {
          if (finished) return;
          const remaining = UNFURL_MAX_BYTES - total;
          if (chunk.byteLength <= remaining) {
            chunks.push(chunk);
            total += chunk.byteLength;
          } else {
            if (remaining > 0) {
              chunks.push(chunk.subarray(0, remaining));
              total += remaining;
            }
            done();
            res.destroy();
          }
        });
        res.on('end', done);
        res.on('close', done);
        res.on('error', (err) => {
          if (!finished) {
            finished = true;
            reject(err);
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Upstream request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchPublicHtmlWithRedirects(
  initialUrl: URL,
): Promise<{ finalUrl: string; contentType: string; html: string; statusCode: number }> {
  const deadlineMs = Date.now() + UNFURL_TIMEOUT_MS;
  let current = initialUrl;

  for (let hop = 0; hop <= UNFURL_MAX_REDIRECTS; hop++) {
    if (Date.now() >= deadlineMs) {
      throw new Error('Upstream request timed out');
    }
    const result = await fetchBoundedHtmlOnce(current, deadlineMs);
    if (result.kind === 'ok') {
      return {
        finalUrl: current.toString(),
        contentType: result.contentType,
        html: result.html,
        statusCode: result.statusCode,
      };
    }

    if (hop === UNFURL_MAX_REDIRECTS) {
      throw new Error('Too many redirects');
    }
    const resolvedNext = (() => {
      try {
        return new URL(result.location, current).toString();
      } catch {
        return '';
      }
    })();
    const validatedNext = validatePublicTargetUrl(resolvedNext);
    if (!validatedNext) {
      throw new Error('Redirect blocked: non-public or unsupported destination');
    }
    current = validatedNext;
  }

  throw new Error('Too many redirects');
}

function setPrivacyHeaders(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
}

/**
 * Registers the opt-in, stateless, zero-retention metadata preview proxy.
 * Never persists or logs target URLs, response HTML, or extracted metadata.
 */
export function registerUnfurlRoutes(app: FastifyInstance, deps: UnfurlRouteDeps): void {
  app.post('/api/unfurl', async (request, reply) => {
    setPrivacyHeaders(reply);

    const user = await deps.getAuthenticatedUser(request.headers.authorization);
    if (!user) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await deps.enforceUserRateLimit('unfurl', user.userId, 120, 60, reply))) {
      return;
    }

    const parsed = UnfurlRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid URL request body' });
    }

    const target = validatePublicTargetUrl(parsed.data.url);
    if (!target) {
      return reply.status(400).send({ error: 'Only public http(s) URLs are allowed' });
    }

    try {
      const response = deps.fetchHtmlOverride
        ? await deps.fetchHtmlOverride(target.toString())
        : await fetchPublicHtmlWithRedirects(target);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        return reply.status(502).send({ error: `Upstream returned ${response.statusCode}` });
      }
      if (response.contentType.includes('application/pdf')) {
        const originFavicon = (() => {
          try {
            return new URL('/favicon.ico', response.finalUrl).toString();
          } catch {
            return '';
          }
        })();
        return {
          detectedKind: 'pdf' as const,
          contentType: 'application/pdf',
          metadata: {
            url: response.finalUrl,
            title: deriveFilenameOrNoteTitle({ kind: 'pdf', url: response.finalUrl }),
            description: '',
            faviconUrl: originFavicon,
            previewImageUrl: '',
          },
        };
      }
      if (response.contentType.startsWith('image/')) {
        const originFavicon = (() => {
          try {
            return new URL('/favicon.ico', response.finalUrl).toString();
          } catch {
            return '';
          }
        })();
        return {
          detectedKind: 'image' as const,
          contentType: response.contentType.split(';')[0]?.trim() || 'image/*',
          metadata: {
            url: response.finalUrl,
            title: deriveFilenameOrNoteTitle({ kind: 'image', url: response.finalUrl }),
            description: '',
            faviconUrl: originFavicon,
            previewImageUrl: response.finalUrl,
          },
        };
      }
      if (
        response.contentType &&
        !response.contentType.includes('text/html') &&
        !response.contentType.includes('application/xhtml+xml')
      ) {
        return reply.status(415).send({ error: 'Target URL did not return HTML, PDF, or image' });
      }

      const metadata: BackfillPageMetadata = parseHtmlMetadata(response.html, response.finalUrl);
      return { metadata, detectedKind: 'link' as const };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Preview fetch failed';
      // Never echo the target URL or upstream stack details back in errors or logs.
      const isBlocked = /blocked|non-public|unsupported/i.test(msg);
      return reply
        .status(isBlocked ? 400 : 502)
        .send({ error: isBlocked ? 'Blocked destination URL' : 'Failed to fetch preview metadata' });
    }
  });
}
