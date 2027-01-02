import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  PresignDownloadRequestSchema,
  PresignUploadRequestSchema,
  RegisteredDeviceSchema,
  SyncCheckpointRequestSchema,
  SyncPullRequestSchema,
  SyncPushRequestSchema,
} from '@tessera/schemas';
import { extensionRegistry } from './registry/extensions.js';
import { createDatabase, type ITesseraDatabase } from './db/index.js';
import { createCacheStore, type ICacheStore } from './cache/redis.js';
import { createBlobStorage, type IBlobStorage } from './storage/r2.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerMosaicRoutes } from './mosaics/routes.js';
import { registerUnfurlRoutes, type BoundedFetchResult } from './unfurl/routes.js';
import { registerRssRoutes } from './rss/routes.js';
import { registerArchiveJobRoutes } from './archive/routes.js';
import { verifyActiveAccessToken } from './auth/session.js';
import {
  InMemorySyncNotifier,
  MAX_SSE_CONNECTIONS_PER_USER,
  type SyncNotifier,
} from './sync/notifier.js';

const EXTENSION_ORIGIN_REGEX = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;

function normalizeOrigin(origin: string): string | null {
  const trimmed = origin.trim();
  if (EXTENSION_ORIGIN_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin === 'null') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export interface BuildServerOptions {
  db?: ITesseraDatabase;
  cache?: ICacheStore;
  blobStorage?: IBlobStorage | null;
  syncNotifier?: SyncNotifier;
  unfurlFetchOverride?: (
    url: string,
  ) => Promise<{ finalUrl: string; contentType: string; html: string; statusCode: number }>;
  /** Enables /api/mosaics endpoints (defaults to ENABLE_MOSAICS === 'true'). */
  enableMosaics?: boolean;
  /** Enables R2 blob storage endpoints (defaults to ENABLE_R2_BLOBS === 'true'; honors injected blobStorage). */
  enableR2Blobs?: boolean;
  /** Enables /api/sync/events SSE stream (defaults to ENABLE_SSE_SYNC !== 'false'). */
  enableSseSync?: boolean;
  /** Enables /api/unfurl metadata proxy (defaults to ENABLE_UNFURL_PROXY !== 'false'). */
  enableUnfurlProxy?: boolean;
  /** Enables /api/rss/fetch CORS proxy (defaults to ENABLE_RSS_PROXY !== 'false'). */
  enableRssProxy?: boolean;
  /** Optional test seam overriding outbound RSS fetching. */
  rssFetchOverride?: (url: string, headers: Record<string, string>) => Promise<BoundedFetchResult>;
  /** Enables /api/archive/jobs queue & worker endpoints (defaults to ENABLE_ARCHIVE_QUEUE === 'true'). */
  enableArchiveQueue?: boolean;
  /** Optional worker secret override for testing archive worker endpoints. */
  archiveWorkerSecret?: string;
}

export const buildServer = async (options: BuildServerOptions = {}) => {
  const db = options.db || createDatabase();
  const cache = options.cache || createCacheStore();
  const r2BlobsEnabled =
    options.enableR2Blobs ??
    (options.blobStorage !== undefined || process.env['ENABLE_R2_BLOBS'] === 'true');
  const sseSyncEnabled = options.enableSseSync ?? process.env['ENABLE_SSE_SYNC'] !== 'false';
  const unfurlProxyEnabled = options.enableUnfurlProxy ?? process.env['ENABLE_UNFURL_PROXY'] !== 'false';
  const rssProxyEnabled = options.enableRssProxy ?? process.env['ENABLE_RSS_PROXY'] !== 'false';
  const archiveQueueEnabled =
    options.enableArchiveQueue ?? process.env['ENABLE_ARCHIVE_QUEUE'] === 'true';
  const blobStorage = !r2BlobsEnabled
    ? null
    : options.blobStorage !== undefined
      ? options.blobStorage
      : createBlobStorage();
  const syncNotifier = options.syncNotifier || new InMemorySyncNotifier();
  const activeStreamClosers = new Set<() => void>();
  const rawMaxTotalSse = Number.parseInt(process.env['MAX_TOTAL_SSE_CONNECTIONS'] || '500', 10);
  const maxTotalSseConnections =
    Number.isFinite(rawMaxTotalSse) && rawMaxTotalSse > 0 ? rawMaxTotalSse : 500;
  if (!process.env['DATABASE_URL']) {
    try {
      await db.initTables();
    } catch (err) {
      console.warn('[Tessera DB Warning] Table initialization deferred:', (err as Error).message);
    }
  }
  const rawProxyHops = process.env['TRUST_PROXY_HOPS'];
  let trustProxy: boolean | ((address: string, hop: number) => boolean) = false;
  if (rawProxyHops !== undefined && rawProxyHops.trim() !== '') {
    const parsedProxyHops = Number.parseInt(rawProxyHops, 10);
    if (Number.isFinite(parsedProxyHops) && parsedProxyHops >= 0) {
      trustProxy = parsedProxyHops === 0 ? false : (_address: string, hop: number) => hop < parsedProxyHops;
    } else {
      console.warn(
        `[Tessera] Ignoring invalid TRUST_PROXY_HOPS=${rawProxyHops}; defaulting to no trusted proxy hops.`,
      );
    }
  }

  const app = Fastify({
    logger: false,
    bodyLimit: 512 * 1024,
    connectionTimeout: 10_000,
    requestTimeout: 15_000,
    trustProxy,
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    const err = error instanceof Error ? error : new Error(String(error));
    const rawStatusCode = typeof (error as { statusCode?: unknown })?.statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : undefined;
    const statusCode = rawStatusCode && rawStatusCode >= 400 && rawStatusCode < 600 ? rawStatusCode : 500;
    console.error(`[Fastify Route Error] [${request.method} ${request.url}]:`, err.message);
    const isProd = process.env['NODE_ENV'] === 'production';
    reply.status(statusCode).send({
      error: isProd && statusCode >= 500 ? 'Internal Server Error' : err.message || 'Internal Server Error',
    });
  });


  const isProduction = process.env['NODE_ENV'] === 'production';
  const configuredCorsOrigins = (process.env['CORS_ORIGIN'] || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowAnyOriginInDev = !isProduction && configuredCorsOrigins.includes('*');
  const allowedCorsOrigins = new Set(
    configuredCorsOrigins
      .filter((o) => o !== '*')
      .map((o) => normalizeOrigin(o))
      .filter((o): o is string => Boolean(o)),
  );
  const devLocalOriginRegex = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

  await app.register(cors as unknown as Parameters<typeof app.register>[0], {
    delegator: async (request: {
      headers: Record<string, string | string[] | undefined>;
      protocol: string;
    }) => {
      const rawHost = request.headers.host;
      const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.toLowerCase();
      const selfOrigin = host ? normalizeOrigin(`${request.protocol}://${host}`) : null;
      return {
        origin: (
          origin: string | undefined,
          cb: (err: Error | null, allow?: boolean) => void,
        ) => {
          if (!origin) return cb(null, true);
          const rawLower = origin.toLowerCase();
          if (!isProduction && (
            rawLower.startsWith('chrome-extension://') ||
            rawLower.startsWith('moz-extension://')
          )) {
            return cb(null, true);
          }
          const normalized = normalizeOrigin(origin);
          if (!normalized) return cb(null, false);
          if (allowAnyOriginInDev) return cb(null, true);
          if (allowedCorsOrigins.has(normalized)) return cb(null, true);
          if (selfOrigin && normalized === selfOrigin) return cb(null, true);
          if (!isProduction && devLocalOriginRegex.test(normalized)) return cb(null, true);
          // Disallowed origins proceed without CORS headers rather than failing with 500.
          return cb(null, false);
        },
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
        allowedHeaders: [
          'Content-Type',
          'Authorization',
          'X-Requested-With',
          'Accept',
          'X-Client-Version',
          'Last-Event-ID',
        ],
        exposedHeaders: ['Retry-After', 'X-Sync-Latest-Seq'],
        credentials: true,
      };
    },
  });

  // Serve static web bundle if present (for single-container deployment; skipped in Vercel serverless)
  if (!process.env['VERCEL']) {
    const candidatePaths = [
      process.env['WEB_DIST_PATH'],
      path.resolve(process.cwd(), 'apps/web/dist'),
      path.resolve(process.cwd(), '../apps/web/dist'),
      path.resolve(process.cwd(), 'web-dist'),
    ].filter(Boolean) as string[];

    const staticRoot = candidatePaths.find((p) => fs.existsSync(p));

    if (staticRoot) {
      await app.register(fastifyStatic as unknown as Parameters<typeof app.register>[0], {
        root: staticRoot,
        prefix: '/',
        wildcard: true,
        setHeaders: (
          res: {
            setHeader?: (name: string, value: string) => void;
            header?: (name: string, value: string) => void;
          },
          filePath: string,
        ) => {
          const setHdr = (name: string, value: string) => {
            if (typeof res.header === 'function') {
              res.header(name, value);
            } else if (typeof res.setHeader === 'function') {
              res.setHeader(name, value);
            }
          };
          if (filePath.endsWith('index.html') || filePath.endsWith('.html')) {
            setHdr('Cache-Control', 'no-cache, no-store, must-revalidate');
            setHdr('Pragma', 'no-cache');
            setHdr('Expires', '0');
          } else if (filePath.includes('/assets/') || filePath.includes('\\assets\\')) {
            setHdr('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      });

      app.setNotFoundHandler((request, reply) => {
        const rawUrl = request.raw.url || '';
        if (rawUrl.startsWith('/api')) {
          return reply.status(404).send({ error: 'Endpoint not found' });
        }
        // Never return index.html for missing scripts/stylesheets/assets
        if (rawUrl.startsWith('/assets') || /\.(js|css|map|png|jpg|jpeg|svg|ico|woff2?|json)$/i.test(rawUrl)) {
          return reply.status(404).send({ error: 'Asset not found' });
        }

        reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
        return (reply as unknown as { sendFile: (file: string) => unknown }).sendFile('index.html');
      });
    }
  }

  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('x-content-type-options')) {
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (!reply.getHeader('x-frame-options')) {
      reply.header('X-Frame-Options', 'DENY');
    }
    if (!reply.getHeader('referrer-policy')) {
      reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (!reply.getHeader('permissions-policy')) {
      reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    return payload;
  });

  // Use preClose (not onClose) because Fastify's server.close() runs before LIFO onClose hooks
  // and would otherwise deadlock waiting on open hijacked SSE streams.
  app.addHook('preClose', async () => {
    for (const closeStream of activeStreamClosers) {
      closeStream();
    }
    activeStreamClosers.clear();
    syncNotifier.closeAll();
  });

  // Liveness check: answers immediately without touching the database so the
  // host knows the server process itself is alive and responsive.
  app.get('/healthz', async () => ({ status: 'ok' }));

  const enforceUserRateLimit = async (
    bucket: string,
    userId: string,
    maxRequests: number,
    windowSeconds: number,
    reply: { header: (name: string, value: string) => unknown; status: (code: number) => { send: (body: unknown) => unknown } },
  ): Promise<boolean> => {
    const count = await cache.incrementRateLimit(`rl:${bucket}:${userId}`, windowSeconds);
    if (count > maxRequests) {
      reply.header('Retry-After', String(windowSeconds));
      reply.status(429).send({ error: 'Rate limit exceeded. Please slow down and retry.' });
      return false;
    }
    return true;
  };

  // Readiness check: confirms the database is reachable AND migrations ran
  // before the load balancer starts sending real user traffic here.
  app.get('/readyz', async (_request, reply) => {
    const [isDatabaseReachable, isSchemaReady] = await Promise.all([
      db.ping(),
      db.isSchemaReady(),
    ]);
    if (!isDatabaseReachable || !isSchemaReady) {
      return reply
        .status(503)
        .send({ status: 'unavailable', db: isDatabaseReachable, schema: isSchemaReady });
    }
    return { status: 'ok', db: true };
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
  }));

  // Register Auth Routes
  registerAuthRoutes(app, db, cache);

  // Reads the logged-in user from the `Authorization: Bearer <token>` header.
  // Verifies both the token signature and that the user has not logged out all devices.
  const getAuthenticatedUserFromHeader = async (
    authHeader: string | undefined,
  ): Promise<{ userId: string } | null> => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const bearerToken = authHeader.slice(7).trim();
    const tokenPayload = await verifyActiveAccessToken(db, bearerToken);
    if (tokenPayload) {
      return { userId: tokenPayload.sub };
    }
    return null;
  };

  // Confirms that any uploaded file keys referenced by a sync actually exist
  // in object storage with the expected byte size before marking them saved.
  const verifyUploadedBlobs = async (
    userId: string,
    blobKeys: string[],
  ): Promise<
    | { ok: true; verifiedKeys: string[] }
    | { ok: false; blobKey: string; transient?: boolean }
  > => {
    const uniqueFileKeys = Array.from(new Set(blobKeys));
    if (uniqueFileKeys.length === 0) return { ok: true, verifiedKeys: [] };
    const storedFileRecords = await db.getBlobsByKeys(userId, uniqueFileKeys);
    const fileRecordByKey = new Map(storedFileRecords.map((record) => [record.blob_key, record]));

    if (blobStorage && typeof blobStorage.headObject === 'function') {
      const headObject = blobStorage.headObject.bind(blobStorage);
      const MAX_VERIFY_BLOBS = 100;
      const HEAD_CONCURRENCY = 8;
      if (uniqueFileKeys.length > MAX_VERIFY_BLOBS) {
        return { ok: false, blobKey: uniqueFileKeys[MAX_VERIFY_BLOBS]! };
      }
      const newlyVerifiedPendingKeys: string[] = [];
      for (let i = 0; i < uniqueFileKeys.length; i += HEAD_CONCURRENCY) {
        const batch = uniqueFileKeys.slice(i, i + HEAD_CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (fileKey) => {
            const fileRecord = fileRecordByKey.get(fileKey);
            if (!fileRecord || fileRecord.status === 'deleted') {
              return { ok: false as const, blobKey: fileKey };
            }
            const storageFileInfo = await headObject(fileKey);
            if (!storageFileInfo) {
              return { ok: false as const, blobKey: fileKey, transient: true };
            }
            if (!storageFileInfo.exists) {
              return { ok: false as const, blobKey: fileKey };
            }
            if (
              storageFileInfo.contentLength !== undefined &&
              storageFileInfo.contentLength !== fileRecord.byte_length
            ) {
              return { ok: false as const, blobKey: fileKey };
            }
            return {
              ok: true as const,
              blobKey: fileKey,
              isPending: fileRecord.status === 'pending',
            };
          }),
        );
        for (const r of results) {
          if (!r.ok) return r;
          if (r.isPending) newlyVerifiedPendingKeys.push(r.blobKey);
        }
      }
      return { ok: true, verifiedKeys: newlyVerifiedPendingKeys };
    }

    // Storage backend without HEAD support (e.g. test doubles): trust DB ownership.
    return {
      ok: true,
      verifiedKeys: storedFileRecords
        .filter((record) => record.status === 'pending')
        .map((record) => record.blob_key),
    };
  };

  // Sync Relay: Push encrypted deltas (authentication required)
  // Body limit is 4 MiB (2× the client's 2 MiB chunk cap) to prevent OOM spikes on 512 MB containers.
  // Verify auth & rate limits in `onRequest` BEFORE Fastify buffers/parses.
  app.post(
    '/api/sync/push',
    {
      bodyLimit: 4 * 1024 * 1024,
      onRequest: async (request, reply) => {
        const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
        if (!authenticatedUser) {
          return reply.status(401).send({ error: 'Authentication required' });
        }
        if (!(await enforceUserRateLimit('sync-push', authenticatedUser.userId, 120, 60, reply))) {
          return;
        }
        request.authContext = {
          userId: authenticatedUser.userId,
          email: '',
          deviceId: '',
        };
      },
    },
    async (request, reply) => {
      const authenticatedUser = request.authContext;
      if (!authenticatedUser) {
        return reply.status(401).send({ error: 'Authentication required' });
      }

      const parsed = SyncPushRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { deltas } = parsed.data;
      const userPrefix = `users/${authenticatedUser.userId}/`;
      const allReferencedBlobKeys = Array.from(
        new Set(deltas.flatMap((d) => d.blobKeys ?? [])),
      );
      if (allReferencedBlobKeys.some((key) => !key.startsWith(userPrefix))) {
        return reply.status(403).send({ error: 'Forbidden blob key access' });
      }

      // Verify blobs BEFORE committing deltas so missing/tampered blobs never leave
      // dangling references inside sync_changelog.
      let verifiedPendingBlobKeys: string[] = [];
      if (allReferencedBlobKeys.length > 0) {
        const verified = await verifyUploadedBlobs(authenticatedUser.userId, allReferencedBlobKeys);
        if (!verified.ok) {
          if (verified.transient) {
            return reply.status(503).send({
              error: 'Blob storage verification temporarily unavailable. Please retry.',
            });
          }
          return reply.status(400).send({
            error: 'Referenced blob upload was not found or failed size verification.',
          });
        }
        verifiedPendingBlobKeys = verified.verifiedKeys;
      }

      const result = await db.appendUserDeltas(authenticatedUser.userId, deltas);
      if (result.quotaExceeded) {
        return reply.status(413).send({
          error: 'Sync changelog quota exceeded',
          quotaBytes: result.quotaBytes,
          usedBytes: result.usedBytes,
        });
      }
      if (verifiedPendingBlobKeys.length > 0) {
        await db.commitBlobs(authenticatedUser.userId, verifiedPendingBlobKeys);
      }

      if (result.latestSeq > 0 && result.accepted > 0) {
        syncNotifier.publish(authenticatedUser.userId, result.latestSeq);
      }
      return result;
    },
  );

  // Sync Relay: SSE invalidation stream (tiny `{ seq }` hints; data plane stays POST /api/sync/pull)
  app.get('/api/sync/events', async (request, reply) => {
    if (!sseSyncEnabled) {
      return reply.status(503).send({ error: 'Realtime sync stream is disabled on this server.' });
    }
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('sync-events', authenticatedUser.userId, 30, 60, reply))) {
      return;
    }

    if (activeStreamClosers.size >= maxTotalSseConnections) {
      return reply.status(503).send({ error: 'Sync event capacity reached. Please retry shortly.' });
    }
    if (syncNotifier.getActiveConnectionCount(authenticatedUser.userId) >= MAX_SSE_CONNECTIONS_PER_USER) {
      return reply.status(429).send({ error: 'Too many active sync streams for this account' });
    }

    // Disable per-request socket idle timeout ONLY for this SSE stream.
    request.raw.setTimeout(0);
    reply.raw.setTimeout(0);

    const corsHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) {
        corsHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      ...corsHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    let cleanup = () => {};

    const safeWrite = (chunk: string): void => {
      if (closed || reply.raw.destroyed || reply.raw.writableEnded) return;
      try {
        reply.raw.write(chunk);
      } catch {
        cleanup();
      }
    };

    const writeSeqEvent = (seq: number) => {
      safeWrite(`id: ${seq}\ndata: ${JSON.stringify({ seq })}\n\n`);
    };

    const keepaliveTimer = setInterval(() => {
      safeWrite(': keepalive\n\n');
    }, 25_000);
    keepaliveTimer.unref?.();

    // Rotate long-lived SSE streams periodically so clients re-authenticate.
    const maxLifetimeTimer = setTimeout(() => {
      cleanup();
    }, 30 * 60_000);
    maxLifetimeTimer.unref?.();

    const unsubscribe = syncNotifier.subscribe(authenticatedUser.userId, (latestSeq) => {
      writeSeqEvent(latestSeq);
    });

    cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepaliveTimer);
      clearTimeout(maxLifetimeTimer);
      unsubscribe();
      activeStreamClosers.delete(cleanup);
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    activeStreamClosers.add(cleanup);
    request.raw.on('close', cleanup);
    request.raw.on('error', cleanup);
    reply.raw.on('close', cleanup);
    reply.raw.on('error', cleanup);

    safeWrite(': connected\n\n');
  });

  // Sync Compaction Checkpoint (authentication required)
  app.post('/api/sync/checkpoint', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('sync-checkpoint', authenticatedUser.userId, 20, 60, reply))) {
      return;
    }

    const parsed = SyncCheckpointRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { snapshotKey, snapshotSeq } = parsed.data;
    if (!snapshotKey.startsWith(`users/${authenticatedUser.userId}/snapshots/`)) {
      return reply.status(403).send({ error: 'Invalid snapshot key ownership' });
    }

    const snapshotCheck = await verifyUploadedBlobs(authenticatedUser.userId, [snapshotKey]);
    if (!snapshotCheck.ok) {
      if (snapshotCheck.transient) {
        return reply.status(503).send({
          error: 'Snapshot blob verification temporarily unavailable. Please retry.',
        });
      }
      return reply.status(400).send({
        error: 'Snapshot blob upload was not found or failed size verification.',
      });
    }
    const checkpoint = await db.applySyncCheckpoint({
      userId: authenticatedUser.userId,
      snapshotKey,
      snapshotSeq,
    });
    if (!checkpoint.ok) {
      return reply.status(400).send({ error: checkpoint.error });
    }
    if (snapshotCheck.verifiedKeys.length > 0) {
      await db.commitBlobs(authenticatedUser.userId, snapshotCheck.verifiedKeys);
    }
    return {
      ok: true,
      minRetainedSeq: checkpoint.minRetainedSeq,
      prunedCount: checkpoint.prunedCount,
    };
  });

  // Presigned R2/S3 Upload & Download (authentication required)
  app.post('/api/blobs/presign-upload', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('blob-upload', authenticatedUser.userId, 60, 60, reply))) {
      return;
    }
    if (!blobStorage || !blobStorage.isConfigured) {
      return reply.status(503).send({ error: 'Object storage is not configured' });
    }

    const parsed = PresignUploadRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { kind, sha256, byteLength, seq } = parsed.data;
    const folder = kind === 'snapshot' ? 'snapshots' : 'blobs';
    const suffix = kind === 'snapshot' && seq !== undefined ? `${seq}-${crypto.randomUUID()}` : crypto.randomUUID();
    const blobKey = `users/${authenticatedUser.userId}/${folder}/${suffix}`;

    const pending = await db.createPendingBlob({
      blobKey,
      userId: authenticatedUser.userId,
      sha256: sha256.toLowerCase(),
      byteLength,
    });
    if (!pending.ok) {
      if (pending.reason === 'quota_exceeded') {
        return reply.status(413).send({
          error: 'Storage quota exceeded',
          quotaBytes: pending.quotaBytes,
          usedBytes: pending.usedBytes,
        });
      }
      return reply.status(404).send({ error: 'User not found' });
    }

    const { url, requiredHeaders } = blobStorage.presignPut({
      key: blobKey,
      contentLength: byteLength,
      sha256Hex: sha256,
      expiresSeconds: 300,
    });

    return {
      blobKey,
      uploadUrl: url,
      expiresIn: 300,
      requiredHeaders,
    };
  });

  app.post('/api/blobs/presign-download', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('blob-download', authenticatedUser.userId, 120, 60, reply))) {
      return;
    }
    if (!blobStorage || !blobStorage.isConfigured) {
      return reply.status(503).send({ error: 'Object storage is not configured' });
    }

    const parsed = PresignDownloadRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const userPrefix = `users/${authenticatedUser.userId}/`;
    const uniqueKeys = Array.from(new Set(parsed.data.blobKeys));
    if (uniqueKeys.some((k) => !k.startsWith(userPrefix))) {
      return reply.status(403).send({ error: 'Forbidden blob key access' });
    }

    const owned = await db.verifyOwnedBlobs(authenticatedUser.userId, uniqueKeys);
    if (owned.length !== uniqueKeys.length) {
      return reply.status(403).send({ error: 'One or more blobs are not owned by this user' });
    }

    const urls: Record<string, string> = {};
    for (const key of owned) {
      urls[key] = blobStorage.presignGet({ key, expiresSeconds: 900 });
    }
    return { urls, expiresIn: 900 };
  });

  // Sync Relay: Pull encrypted deltas by cursor (authentication required)
  app.post('/api/sync/pull', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('sync-pull', authenticatedUser.userId, 120, 60, reply))) {
      return;
    }

    const parsed = SyncPullRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { sinceCursor, limit } = parsed.data;

    // Always read directly from the database (single PK lookup on user_sync_state)
    // so pulls are strongly consistent and never masked by a stale Redis seq key.
    const result = await db.getUserDeltasSince(authenticatedUser.userId, sinceCursor, limit);
    const { latestSeq, ...body } = result;
    if (typeof latestSeq === 'number' && Number.isFinite(latestSeq) && latestSeq >= 0) {
      reply.header('X-Sync-Latest-Seq', String(latestSeq));
    }
    return body;
  });

  // Device Registry (authentication required)
  app.post('/api/devices/register', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const parsed = RegisteredDeviceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    await db.upsertDevice({
      id: parsed.data.id,
      userId: authenticatedUser.userId,
      name: parsed.data.name,
      publicKeyHex: parsed.data.publicKey,
    });
    return { success: true };
  });

  app.get('/api/devices', async (request, reply) => {
    const authenticatedUser = await getAuthenticatedUserFromHeader(request.headers.authorization);
    if (!authenticatedUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const devices = await db.listDevicesForUser(authenticatedUser.userId);
    return { devices };
  });

  // Extension Registry
  app.get('/api/registry/extensions', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=3600');
    return { extensions: extensionRegistry.listExtensions() };
  });

  // Unlisted E2EE Mosaics (disabled by default unless ENABLE_MOSAICS=true)
  const mosaicsEnabled = options.enableMosaics ?? process.env['ENABLE_MOSAICS'] === 'true';
  if (mosaicsEnabled) {
    registerMosaicRoutes(app, {
      db,
      cache,
      blobStorage,
      getAuthenticatedUser: getAuthenticatedUserFromHeader,
      enforceUserRateLimit,
    });
  }

  // Opt-in stateless, zero-retention metadata preview proxy (SSRF-hardened, no persistence/logs)
  if (unfurlProxyEnabled) {
    registerUnfurlRoutes(app, {
      getAuthenticatedUser: getAuthenticatedUserFromHeader,
      enforceUserRateLimit,
      fetchHtmlOverride: options.unfurlFetchOverride,
    });
  }

  // Opt-in stateless, zero-retention RSS/Atom fetch proxy (disabled unless ENABLE_RSS_PROXY=true)
  if (rssProxyEnabled) {
    registerRssRoutes(app, {
      getAuthenticatedUser: getAuthenticatedUserFromHeader,
      enforceUserRateLimit,
      fetchFeedOverride: options.rssFetchOverride,
    });
  }

  // Phase 2: Full-Page Archive Job Queue (disabled by default until R2 + Playwright worker are live)
  if (archiveQueueEnabled) {
    registerArchiveJobRoutes(app, {
      db,
      blobStorage,
      getAuthenticatedUser: getAuthenticatedUserFromHeader,
      enforceUserRateLimit,
      workerSecret: options.archiveWorkerSecret,
    });
  }

  return app;
};
