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
import { verifyAccessToken } from './auth/jwt.js';

export interface BuildServerOptions {
  db?: ITesseraDatabase;
  cache?: ICacheStore;
  blobStorage?: IBlobStorage | null;
}

export const buildServer = async (options: BuildServerOptions = {}) => {
  const db = options.db || createDatabase();
  const cache = options.cache || createCacheStore();
  const blobStorage =
    options.blobStorage !== undefined ? options.blobStorage : createBlobStorage();
  if (!process.env['DATABASE_URL']) {
    try {
      await db.initTables();
    } catch (err) {
      console.warn('[Tessera DB Warning] Table initialization deferred:', (err as Error).message);
    }
  }
  const app = Fastify({
    logger: false,
    bodyLimit: 512 * 1024,
    connectionTimeout: 10_000,
    requestTimeout: 15_000,
    trustProxy: true,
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


  await app.register(cors as unknown as Parameters<typeof app.register>[0], {
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return cb(null, true);
      const configuredOrigin = process.env['CORS_ORIGIN'];
      if (configuredOrigin) {
        if (configuredOrigin === '*') return cb(null, true);
        const allowed = configuredOrigin.split(',').map((o) => o.trim().toLowerCase());
        if (allowed.includes(origin.toLowerCase())) return cb(null, true);
      }
      const lower = origin.toLowerCase();
      if (
        lower.startsWith('http://localhost:') ||
        lower.startsWith('https://localhost:') ||
        lower.startsWith('http://127.0.0.1:') ||
        lower.startsWith('https://127.0.0.1:') ||
        lower.startsWith('chrome-extension://') ||
        lower.startsWith('moz-extension://') ||
        lower.endsWith('.vercel.app') ||
        Boolean(process.env['VERCEL'])
      ) {
        return cb(null, true);
      }
      return cb(new Error('Not allowed by CORS policy'), false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
    credentials: true,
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
        setHeaders: (res: { setHeader: (name: string, value: string) => void }, filePath: string) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (filePath.includes('/assets/') || filePath.includes('\\assets\\')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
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

  // Health & Readiness checks
  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/readyz', async (_request, reply) => {
    const dbOk = await db.ping();
    if (!dbOk) {
      return reply.status(503).send({ status: 'unavailable', db: false });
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

  // Principal authentication helper for sync endpoints
  const getAuthenticatedPrincipal = (authHeader: string | undefined): { userId: string } | null => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const token = authHeader.slice(7).trim();
    const payload = verifyAccessToken(token);
    if (payload) {
      return { userId: payload.sub };
    }
    return null;
  };

  // Sync Relay: Push encrypted deltas (authentication required)
  app.post('/api/sync/push', async (request, reply) => {
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const parsed = SyncPushRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { deltas } = parsed.data;

    const result = await db.appendUserDeltas(principal.userId, deltas);
    const userPrefix = `users/${principal.userId}/`;
    const referencedBlobKeys = deltas
      .flatMap((d) => d.blobKeys ?? [])
      .filter((key) => key.startsWith(userPrefix));
    if (referencedBlobKeys.length > 0) {
      await db.commitBlobs(principal.userId, referencedBlobKeys);
    }

    if (process.env['ENABLE_SYNC_SEQ_CACHE'] === 'true' && result.latestSeq > 0) {
      await cache.advanceSyncLatestSeq(principal.userId, result.latestSeq);
    }
    return result;
  });

  // Sync Compaction Checkpoint (authentication required)
  app.post('/api/sync/checkpoint', async (request, reply) => {
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const parsed = SyncCheckpointRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { snapshotKey, snapshotSeq } = parsed.data;
    if (!snapshotKey.startsWith(`users/${principal.userId}/snapshots/`)) {
      return reply.status(403).send({ error: 'Invalid snapshot key ownership' });
    }

    await db.commitBlobs(principal.userId, [snapshotKey]);
    const checkpoint = await db.applySyncCheckpoint({
      userId: principal.userId,
      snapshotKey,
      snapshotSeq,
    });
    if (!checkpoint.ok) {
      return reply.status(400).send({ error: checkpoint.error });
    }
    return {
      ok: true,
      minRetainedSeq: checkpoint.minRetainedSeq,
      prunedCount: checkpoint.prunedCount,
    };
  });

  // Presigned R2/S3 Upload & Download (authentication required)
  app.post('/api/blobs/presign-upload', async (request, reply) => {
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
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
    const blobKey = `users/${principal.userId}/${folder}/${suffix}`;

    const pending = await db.createPendingBlob({
      blobKey,
      userId: principal.userId,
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
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!blobStorage || !blobStorage.isConfigured) {
      return reply.status(503).send({ error: 'Object storage is not configured' });
    }

    const parsed = PresignDownloadRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const userPrefix = `users/${principal.userId}/`;
    const uniqueKeys = Array.from(new Set(parsed.data.blobKeys));
    if (uniqueKeys.some((k) => !k.startsWith(userPrefix))) {
      return reply.status(403).send({ error: 'Forbidden blob key access' });
    }

    const owned = await db.verifyOwnedBlobs(principal.userId, uniqueKeys);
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
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const parsed = SyncPullRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { sinceCursor, limit } = parsed.data;

    if (process.env['ENABLE_SYNC_SEQ_CACHE'] === 'true') {
      const cachedSeq = await cache.getSyncLatestSeq(principal.userId);
      if (cachedSeq !== null && sinceCursor >= cachedSeq) {
        return { deltas: [], nextCursor: sinceCursor, hasMore: false };
      }
    }

    const result = await db.getUserDeltasSince(principal.userId, sinceCursor, limit);
    if (
      process.env['ENABLE_SYNC_SEQ_CACHE'] === 'true' &&
      !result.hasMore &&
      !result.resetRequired
    ) {
      await cache.advanceSyncLatestSeq(principal.userId, result.nextCursor);
    }
    return result;
  });

  // Device Registry (authentication required)
  app.post('/api/devices/register', async (request, reply) => {
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const parsed = RegisteredDeviceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    await db.upsertDevice({
      id: parsed.data.id,
      userId: principal.userId,
      name: parsed.data.name,
      publicKeyHex: parsed.data.publicKey,
    });
    return { success: true };
  });

  app.get('/api/devices', async (request, reply) => {
    const authHeader = request.headers.authorization;
    const principal = getAuthenticatedPrincipal(authHeader);
    if (!principal) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const devices = await db.listDevicesForUser(principal.userId);
    return { devices };
  });

  // Extension Registry
  app.get('/api/registry/extensions', async () => {
    return { extensions: extensionRegistry.listExtensions() };
  });

  return app;
};
