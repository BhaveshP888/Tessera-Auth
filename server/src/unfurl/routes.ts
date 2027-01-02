import dns from 'node:dns';
import net from 'node:net';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  deriveFilenameOrNoteTitle,
  parseHtmlMetadata,
  type BackfillPageMetadata,
} from '@tessera/core';

const UNFURL_TIMEOUT_MS = 10_000;
const UNFURL_MAX_DECOMPRESSED_BYTES = 512 * 1024;
const UNFURL_MAX_REDIRECTS = 5;
const MAX_CONCURRENT_OUTBOUND_FETCHES = 10;
let activeOutboundFetches = 0;

export class UpstreamConcurrencyLimitError extends Error {
  constructor() {
    super('Too many concurrent outbound fetch requests');
    this.name = 'UpstreamConcurrencyLimitError';
  }
}

export async function withOutboundFetchSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeOutboundFetches >= MAX_CONCURRENT_OUTBOUND_FETCHES) {
    throw new UpstreamConcurrencyLimitError();
  }
  activeOutboundFetches++;
  try {
    return await fn();
  } finally {
    activeOutboundFetches--;
  }
}
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const PRIMARY_UA = 'TesseraMetadataPreview/1.0 (+https://tesserabm.pages.dev)';
const SOCIAL_FALLBACK_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const BROWSER_FALLBACK_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
    // Prefer IPv4 addresses when dual-stack so IPv4-only containers (e.g. Render Free)
    // do not fail with ENETUNREACH on AAAA records.
    const ipv4 = addresses.filter((entry) => entry.family === 4);
    const ordered = ipv4.length > 0 ? ipv4 : addresses;
    if (wantsAll) {
      callback(null, ordered);
    } else {
      const chosen = ordered[0]!;
      callback(null, chosen.address, chosen.family);
    }
  });
}

function extractCharsetFromContentType(contentType: string): string {
  const match = contentType.match(/charset\s*=\s*"?([a-zA-Z0-9._-]+)"?/i);
  return match?.[1]?.toLowerCase() ?? '';
}

function extractCharsetFromHeadBytes(raw: Buffer): string {
  const prefix = raw.subarray(0, 2048).toString('latin1');
  const metaCharset = prefix.match(/<meta[^>]+charset\s*=\s*["']?([a-zA-Z0-9._-]+)/i);
  if (metaCharset?.[1]) return metaCharset[1].toLowerCase();
  const equiv = prefix.match(/content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i);
  return equiv?.[1]?.toLowerCase() ?? '';
}

function decodeHtmlBuffer(raw: Buffer, contentType: string): string {
  const declared =
    extractCharsetFromContentType(contentType) || extractCharsetFromHeadBytes(raw) || 'utf-8';
  try {
    return new TextDecoder(declared, { fatal: false }).decode(raw);
  } catch {
    return raw.toString('utf-8');
  }
}

export function resolveOEmbedEndpoint(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (
    host === 'youtube.com' &&
    (parsed.pathname === '/watch' || parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/'))
  ) {
    return new URL(`https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`);
  }
  if (host === 'youtu.be' && parsed.pathname.length > 1) {
    return new URL(`https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`);
  }
  if (host === 'vimeo.com' && /^\/\d+/.test(parsed.pathname)) {
    return new URL(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(parsed.toString())}`);
  }
  if (host === 'open.spotify.com' && parsed.pathname.length > 1) {
    return new URL(`https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.toString())}`);
  }
  if (host === 'soundcloud.com' && parsed.pathname.split('/').filter(Boolean).length >= 2) {
    return new URL(`https://soundcloud.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`);
  }
  return null;
}

async function assertPublicDns(hostname: string): Promise<void> {
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (net.isIP(cleanHost) !== 0) {
    if (isBlockedIpAddress(cleanHost)) {
      throw new Error('Blocked non-public IP address');
    }
    return;
  }
  const addresses = await dns.promises.lookup(cleanHost, { all: true, verbatim: true });
  if (!addresses || addresses.length === 0) {
    throw new Error('DNS lookup returned no addresses');
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error('Blocked non-public IP address');
    }
  }
}

export class UpstreamBodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Upstream response exceeded ${maxBytes} bytes`);
    this.name = 'UpstreamBodyTooLargeError';
  }
}

export interface BoundedFetchOptions {
  userAgent: string;
  accept: string;
  stopAtHeadClose: boolean;
  allowedContentTypes?: string[];
  maxBytes?: number;
  rejectOnOverflow?: boolean;
  extraHeaders?: Record<string, string>;
}

export interface BoundedFetchResult {
  finalUrl: string;
  contentType: string;
  html: string;
  statusCode: number;
  byteLength?: number;
  etag?: string;
  lastModified?: string;
}

async function readBoundedWebStream(
  response: Response,
  contentType: string,
  stopAtHeadClose: boolean,
  maxBytes: number = UNFURL_MAX_DECOMPRESSED_BYTES,
  rejectOnOverflow: boolean = false,
): Promise<{ body: string; byteLength: number }> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const raw = Buffer.from(await response.arrayBuffer());
    if (rejectOnOverflow && raw.byteLength > maxBytes) {
      throw new UpstreamBodyTooLargeError(maxBytes);
    }
    const sliced = raw.byteLength > maxBytes ? raw.subarray(0, maxBytes) : raw;
    const body =
      contentType.includes('application/json') || contentType.includes('xml')
        ? sliced.toString('utf-8')
        : decodeHtmlBuffer(sliced, contentType);
    return { body, byteLength: sliced.byteLength };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let headTail = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (rejectOnOverflow) {
          await reader.cancel().catch(() => {});
          throw new UpstreamBodyTooLargeError(maxBytes);
        }
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
      if (stopAtHeadClose && total >= 16_384) {
        const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('latin1');
        if (/<\/head\s*>/i.test(headTail + view)) {
          await reader.cancel().catch(() => {});
          break;
        }
        headTail = view.slice(-16);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks);
  const body =
    contentType.includes('application/json') || contentType.includes('xml')
      ? merged.toString('utf-8')
      : decodeHtmlBuffer(merged, contentType);
  return { body, byteLength: merged.byteLength };
}

async function fetchBoundedBodyOnce(
  target: URL,
  deadlineMs: number,
  options: BoundedFetchOptions,
): Promise<
  | { kind: 'redirect'; location: string }
  | {
      kind: 'ok';
      contentType: string;
      body: string;
      byteLength: number;
      statusCode: number;
      etag?: string;
      lastModified?: string;
    }
> {
  await assertPublicDns(target.hostname);

  const remainingMs = Math.max(250, deadlineMs - Date.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingMs);

  try {
    // Native fetch works consistently across Bun 1.2+, Bun 1.4+, and Node 20+
    // (avoiding Bun 1.2 node:https custom `lookup` BoringSSL/socket bugs).
    const res = await fetch(target.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': options.userAgent,
        Accept: options.accept,
        'Accept-Language': 'en-US,en;q=0.9',
        ...(options.extraHeaders ?? {}),
      },
    });

    const statusCode = res.status;
    const location = res.headers.get('location') ?? '';
    const etag = res.headers.get('etag') ?? undefined;
    const lastModified = res.headers.get('last-modified') ?? undefined;
    if (REDIRECT_STATUSES.has(statusCode) && location) {
      await res.body?.cancel?.().catch(() => {});
      return { kind: 'redirect', location };
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isBinaryMedia =
      contentType.includes('application/pdf') || contentType.startsWith('image/');
    if (statusCode === 304 || statusCode < 200 || statusCode >= 300 || isBinaryMedia) {
      await res.body?.cancel?.().catch(() => {});
      return { kind: 'ok', contentType, body: '', byteLength: 0, statusCode, etag, lastModified };
    }

    const allowedList = options.allowedContentTypes ?? [
      'text/html',
      'application/xhtml+xml',
      'application/json',
    ];
    const isAllowedText =
      !contentType || allowedList.some((allowed) => contentType.includes(allowed));
    if (!isAllowedText) {
      await res.body?.cancel?.().catch(() => {});
      return { kind: 'ok', contentType, body: '', byteLength: 0, statusCode, etag, lastModified };
    }

    const { body, byteLength } = await readBoundedWebStream(
      res,
      contentType,
      options.stopAtHeadClose,
      options.maxBytes ?? UNFURL_MAX_DECOMPRESSED_BYTES,
      options.rejectOnOverflow ?? false,
    );
    return { kind: 'ok', contentType, body, byteLength, statusCode, etag, lastModified };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPublicWithRedirects(
  initialUrl: URL,
  deadlineMs: number,
  options: BoundedFetchOptions,
): Promise<BoundedFetchResult> {
  return withOutboundFetchSlot(async () => {
    let current = initialUrl;

    for (let hop = 0; hop <= UNFURL_MAX_REDIRECTS; hop++) {
      if (Date.now() >= deadlineMs) {
        throw new Error('Upstream request timed out');
      }
      const result = await fetchBoundedBodyOnce(current, deadlineMs, options);
      if (result.kind === 'ok') {
        return {
          finalUrl: current.toString(),
          contentType: result.contentType,
          html: result.body,
          statusCode: result.statusCode,
          byteLength: result.byteLength,
          ...(result.etag ? { etag: result.etag } : {}),
          ...(result.lastModified ? { lastModified: result.lastModified } : {}),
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
  });
}

async function tryFetchOEmbedMetadata(
  target: URL,
  deadlineMs: number,
): Promise<BackfillPageMetadata | null> {
  const endpoint = resolveOEmbedEndpoint(target.toString());
  if (!endpoint) return null;
  const validated = validatePublicTargetUrl(endpoint.toString());
  if (!validated) return null;

  try {
    const res = await fetchPublicWithRedirects(validated, deadlineMs, {
      userAgent: PRIMARY_UA,
      accept: 'application/json',
      stopAtHeadClose: false,
    });
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.html) return null;
    const data = JSON.parse(res.html) as Record<string, unknown>;
    const title = typeof data['title'] === 'string' ? data['title'].trim().slice(0, 512) : '';
    const author =
      typeof data['author_name'] === 'string' ? data['author_name'].trim().slice(0, 200) : '';
    const rawThumb =
      typeof data['thumbnail_url'] === 'string' ? data['thumbnail_url'].trim() : '';
    const safeThumb = rawThumb && validatePublicTargetUrl(rawThumb) ? rawThumb : '';
    if (!title && !safeThumb) return null;
    return {
      url: target.toString(),
      title,
      description: author ? `By ${author}` : '',
      faviconUrl: `${target.origin}/favicon.ico`,
      previewImageUrl: safeThumb,
    };
  } catch {
    return null;
  }
}

async function fetchPublicHtmlWithRedirects(
  initialUrl: URL,
): Promise<{ finalUrl: string; contentType: string; html: string; statusCode: number }> {
  const deadlineMs = Date.now() + UNFURL_TIMEOUT_MS;
  const accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  const primary = await fetchPublicWithRedirects(initialUrl, deadlineMs, {
    userAgent: PRIMARY_UA,
    accept,
    stopAtHeadClose: true,
  });

  const needsBotRetry =
    primary.statusCode === 403 ||
    primary.statusCode === 406 ||
    primary.statusCode === 429 ||
    (primary.statusCode >= 200 &&
      primary.statusCode < 300 &&
      primary.contentType.includes('text/html') &&
      primary.html.length > 0 &&
      primary.html.length < 32_768 &&
      !/og:image|twitter:image/i.test(primary.html));

  if (!needsBotRetry || Date.now() >= deadlineMs - 800) {
    return primary;
  }

  let best = primary;
  for (const fallbackUa of [SOCIAL_FALLBACK_UA, BROWSER_FALLBACK_UA]) {
    if (Date.now() >= deadlineMs - 800) break;
    try {
      const attempt = await fetchPublicWithRedirects(initialUrl, deadlineMs, {
        userAgent: fallbackUa,
        accept,
        stopAtHeadClose: true,
      });
      if (attempt.statusCode >= 200 && attempt.statusCode < 300 && attempt.html) {
        return attempt;
      }
      if (best.statusCode >= 400 && attempt.statusCode < 400) {
        best = attempt;
      }
    } catch {
      // Keep best result so far and try next fallback.
    }
  }
  return best;
}

export function setPrivacyHeaders(reply: FastifyReply): void {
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
      if (!deps.fetchHtmlOverride) {
        const oembed = await tryFetchOEmbedMetadata(target, Date.now() + 4_000);
        if (oembed) {
          return { metadata: oembed, detectedKind: 'link' as const };
        }
      }

      const response = deps.fetchHtmlOverride
        ? await deps.fetchHtmlOverride(target.toString())
        : await fetchPublicHtmlWithRedirects(target);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        return reply
          .status(502)
          .send({ error: `Upstream returned HTTP ${response.statusCode}`, upstreamStatus: response.statusCode });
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
      if (error instanceof UpstreamConcurrencyLimitError) {
        reply.header('Retry-After', '2');
        return reply.status(503).send({ error: 'Preview proxy busy; retry shortly', errorCode: 'busy' });
      }
      const msg = error instanceof Error ? error.message : 'Preview fetch failed';
      const rawCode =
        error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : '';
      // Never echo or log the target URL; emit only a coarse failure category.
      const errorCode = /blocked|non-public|unsupported/i.test(msg)
        ? 'blocked_destination'
        : /abort|timeout|timed out/i.test(msg)
          ? 'timeout'
          : /too many redirects/i.test(msg)
            ? 'too_many_redirects'
            : /dns|enotfound|eai_again/i.test(msg + rawCode)
              ? 'dns_failed'
              : /cert|tls|ssl/i.test(msg + rawCode)
                ? 'tls_error'
                : rawCode || 'fetch_failed';
      const isBlocked = errorCode === 'blocked_destination';
      console.warn('[unfurl] failed:', errorCode);
      return reply.status(isBlocked ? 400 : 502).send({
        error: isBlocked ? 'Blocked destination URL' : 'Failed to fetch preview metadata',
        errorCode,
      });
    }
  });
}
