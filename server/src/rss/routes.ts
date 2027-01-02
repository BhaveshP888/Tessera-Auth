import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  FEED_MAX_XML_BYTES,
  RssFetchProxyRequestSchema,
} from '@tessera/schemas';
import {
  UpstreamBodyTooLargeError,
  UpstreamConcurrencyLimitError,
  fetchPublicWithRedirects,
  setPrivacyHeaders,
  validatePublicTargetUrl,
  type BoundedFetchResult,
} from '../unfurl/routes.js';

const RSS_FETCH_TIMEOUT_MS = 10_000;
const RSS_CACHE_TTL_MS = 15 * 60 * 1000;
const RSS_CACHE_MAX_ENTRIES = 64;
const RSS_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const RSS_CACHE_MAX_ITEM_BYTES = 512 * 1024;
const RSS_RATE_LIMIT_MAX = 60;
const RSS_RATE_LIMIT_WINDOW_SEC = 60;
const RSS_UA = 'TesseraRssReader/1.0 (+https://tesserabm.pages.dev)';

const ALLOWED_RSS_CONTENT_TYPES = [
  'application/rss+xml',
  'application/atom+xml',
  'application/xml',
  'text/xml',
  'text/plain',
];

export interface RssRouteDeps {
  getAuthenticatedUser: (authHeader: string | undefined) => Promise<{ userId: string } | null>;
  enforceUserRateLimit: (
    bucket: string,
    userId: string,
    maxRequests: number,
    windowSeconds: number,
    reply: FastifyReply,
  ) => Promise<boolean>;
  /** Optional test seam overriding outbound feed fetching. */
  fetchFeedOverride?: (
    url: string,
    headers: Record<string, string>,
  ) => Promise<BoundedFetchResult>;
}

interface CacheEntry {
  expiresAt: number;
  byteLength: number;
  finalUrl: string;
  contentType: string;
  xml: string;
  etag?: string;
  lastModified?: string;
}

function hashUrlKey(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

function looksLikeXmlFeed(body: string): boolean {
  const head = body.slice(0, 1024).trimStart();
  return /^<\?xml|^<rss\b|^<feed\b|^<rdf:rdf\b|^<[a-z0-9_-]+:feed\b/i.test(head);
}

/**
 * Registers the opt-in, stateless RSS/Atom fetch proxy (`ENABLE_RSS_PROXY=true`).
 * Never persists subscriptions or feed items and never logs feed URLs.
 * Uses a short in-memory cache keyed by sha256(url) to stay polite to origins.
 */
export function registerRssRoutes(app: FastifyInstance, deps: RssRouteDeps): void {
  const memoryCache = new Map<string, CacheEntry>();
  let totalCachedBytes = 0;

  const deleteEntry = (key: string) => {
    const existing = memoryCache.get(key);
    if (!existing) return;
    totalCachedBytes = Math.max(0, totalCachedBytes - existing.byteLength);
    memoryCache.delete(key);
  };

  const pruneCacheIfNeeded = (now: number, incomingBytes: number) => {
    for (const [k, entry] of memoryCache) {
      if (entry.expiresAt <= now) deleteEntry(k);
    }
    while (
      memoryCache.size > 0 &&
      (memoryCache.size >= RSS_CACHE_MAX_ENTRIES ||
        totalCachedBytes + incomingBytes > RSS_CACHE_MAX_BYTES)
    ) {
      const oldestKey = memoryCache.keys().next().value;
      if (!oldestKey) break;
      deleteEntry(oldestKey);
    }
  };

  app.post('/api/rss/fetch', async (request, reply) => {
    setPrivacyHeaders(reply);

    const user = await deps.getAuthenticatedUser(request.headers.authorization);
    if (!user) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (
      !(await deps.enforceUserRateLimit(
        'rss:fetch',
        user.userId,
        RSS_RATE_LIMIT_MAX,
        RSS_RATE_LIMIT_WINDOW_SEC,
        reply,
      ))
    ) {
      return;
    }

    const parsed = RssFetchProxyRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid RSS feed request body' });
    }

    const target = validatePublicTargetUrl(parsed.data.url);
    if (!target) {
      return reply.status(400).send({ error: 'Only public http(s) URLs are allowed' });
    }

    const cacheKey = hashUrlKey(target.toString());
    const now = Date.now();
    const cached = memoryCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      // Promote entry to MRU position for true LRU eviction.
      memoryCache.delete(cacheKey);
      memoryCache.set(cacheKey, cached);
      if (
        (parsed.data.etag && cached.etag && parsed.data.etag === cached.etag) ||
        (parsed.data.lastModified &&
          cached.lastModified &&
          parsed.data.lastModified === cached.lastModified)
      ) {
        return {
          notModified: true,
          finalUrl: cached.finalUrl,
          etag: cached.etag,
          lastModified: cached.lastModified,
        };
      }
      return {
        notModified: false,
        finalUrl: cached.finalUrl,
        contentType: cached.contentType,
        xml: cached.xml,
        etag: cached.etag,
        lastModified: cached.lastModified,
        cached: true,
      };
    }

    const extraHeaders: Record<string, string> = {};
    if (parsed.data.etag) extraHeaders['If-None-Match'] = parsed.data.etag;
    if (parsed.data.lastModified) extraHeaders['If-Modified-Since'] = parsed.data.lastModified;

    try {
      const response = deps.fetchFeedOverride
        ? await deps.fetchFeedOverride(target.toString(), extraHeaders)
        : await fetchPublicWithRedirects(target, now + RSS_FETCH_TIMEOUT_MS, {
            userAgent: RSS_UA,
            accept:
              'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1',
            stopAtHeadClose: false,
            allowedContentTypes: ALLOWED_RSS_CONTENT_TYPES,
            maxBytes: FEED_MAX_XML_BYTES,
            rejectOnOverflow: true,
            extraHeaders,
          });

      if (response.statusCode === 304) {
        return {
          notModified: true,
          finalUrl: response.finalUrl,
          etag: response.etag ?? parsed.data.etag,
          lastModified: response.lastModified ?? parsed.data.lastModified,
        };
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        return reply.status(502).send({
          error: `Upstream returned HTTP ${response.statusCode}`,
          upstreamStatus: response.statusCode,
        });
      }

      const byteLength = response.byteLength ?? Buffer.byteLength(response.html, 'utf-8');
      if (byteLength > FEED_MAX_XML_BYTES) {
        return reply.status(413).send({
          error: 'Feed exceeds the 1.5 MB size limit',
        });
      }

      const contentType = response.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      const isAllowedType =
        !contentType || ALLOWED_RSS_CONTENT_TYPES.some((t) => contentType.includes(t));
      if (!isAllowedType || !response.html || !looksLikeXmlFeed(response.html)) {
        return reply.status(415).send({
          error: 'Target URL did not return a valid RSS or Atom XML feed',
        });
      }

      if (byteLength <= RSS_CACHE_MAX_ITEM_BYTES) {
        deleteEntry(cacheKey);
        pruneCacheIfNeeded(Date.now(), byteLength);
        memoryCache.set(cacheKey, {
          expiresAt: Date.now() + RSS_CACHE_TTL_MS,
          byteLength,
          finalUrl: response.finalUrl,
          contentType: contentType || 'application/xml',
          xml: response.html,
          etag: response.etag,
          lastModified: response.lastModified,
        });
        totalCachedBytes += byteLength;
      }

      return {
        notModified: false,
        finalUrl: response.finalUrl,
        contentType: contentType || 'application/xml',
        xml: response.html,
        etag: response.etag,
        lastModified: response.lastModified,
      };
    } catch (error: unknown) {
      if (error instanceof UpstreamBodyTooLargeError) {
        return reply.status(413).send({ error: 'Feed exceeds the 1.5 MB size limit' });
      }
      if (error instanceof UpstreamConcurrencyLimitError) {
        reply.header('Retry-After', '2');
        return reply.status(503).send({ error: 'RSS proxy busy; retry shortly' });
      }
      const msg = error instanceof Error ? error.message : 'Feed fetch failed';
      const isBlocked = /blocked|non-public|unsupported/i.test(msg);
      const isTimeout = /abort|timeout|timed out/i.test(msg);
      console.warn('[rss-proxy] failed:', isBlocked ? 'blocked_destination' : isTimeout ? 'timeout' : 'fetch_failed');
      return reply.status(isBlocked ? 400 : 502).send({
        error: isBlocked ? 'Blocked destination URL' : 'Failed to fetch RSS feed',
      });
    }
  });
}
