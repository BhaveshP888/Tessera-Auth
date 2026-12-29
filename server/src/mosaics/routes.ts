import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  CreateMosaicRequestSchema,
  MAX_ACTIVE_MOSAICS_PER_USER,
  MAX_MOSAIC_CIPHERTEXT_BYTES,
  MAX_MOSAIC_OWNER_META_BYTES,
  MosaicIdSchema,
  UpdateMosaicRequestSchema,
  type MosaicExpiryOption,
} from '@tessera/schemas';
import type { ITesseraDatabase } from '../db/index.js';
import type { ICacheStore } from '../cache/redis.js';
import type { IBlobStorage } from '../storage/r2.js';

const EXPIRY_MS_MAP: Record<MosaicExpiryOption, number | null> = {
  never: null,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

const estimateDecodedByteLength = (b64: string): number => {
  const clean = b64.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
};

const setPublicMosaicHeaders = (reply: FastifyReply): void => {
  reply.header('Cache-Control', 'no-store');
  reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Content-Type-Options', 'nosniff');
};

export interface RegisterMosaicRoutesOptions {
  db: ITesseraDatabase;
  cache: ICacheStore;
  blobStorage: IBlobStorage | null;
  getAuthenticatedUser: (
    authHeader: string | undefined,
  ) => Promise<{ userId: string } | null>;
  enforceUserRateLimit: (
    bucket: string,
    userId: string,
    maxRequests: number,
    windowSeconds: number,
    reply: FastifyReply,
  ) => Promise<boolean>;
}

export const registerMosaicRoutes = (
  app: FastifyInstance,
  options: RegisterMosaicRoutesOptions,
): void => {
  const { db, cache, blobStorage, getAuthenticatedUser, enforceUserRateLimit } = options;

  app.post('/api/mosaics', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const allowed = await enforceUserRateLimit(
      'mosaic-create',
      authUser.userId,
      20,
      3600,
      reply,
    );
    if (!allowed) return;

    const parsed = CreateMosaicRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message || 'Invalid Mosaic request' });
    }

    const byteLength = estimateDecodedByteLength(parsed.data.ciphertext);
    if (byteLength <= 0 || byteLength > MAX_MOSAIC_CIPHERTEXT_BYTES) {
      return reply.status(413).send({
        error: `Mosaic exceeds the ${Math.floor(MAX_MOSAIC_CIPHERTEXT_BYTES / 1024)} KiB limit.`,
      });
    }

    const ownerMetaBytes = estimateDecodedByteLength(parsed.data.ownerMetaCiphertext);
    if (ownerMetaBytes <= 0 || ownerMetaBytes > MAX_MOSAIC_OWNER_META_BYTES) {
      return reply.status(400).send({ error: 'Invalid Mosaic metadata payload size.' });
    }

    const expiryMs = EXPIRY_MS_MAP[parsed.data.expiry];
    const expiresAt = expiryMs !== null ? new Date(Date.now() + expiryMs).toISOString() : null;

    const created = await db.createMosaic({
      id: parsed.data.id,
      userId: authUser.userId,
      visibility: parsed.data.visibility,
      ciphertext: parsed.data.ciphertext,
      nonce: parsed.data.nonce,
      ownerMetaCiphertext: parsed.data.ownerMetaCiphertext,
      ownerMetaNonce: parsed.data.ownerMetaNonce,
      byteLength,
      expiresAt,
      maxActivePerUser: MAX_ACTIVE_MOSAICS_PER_USER,
    });

    if (!created.ok) {
      if (created.reason === 'limit_exceeded') {
        return reply.status(429).send({
          error: `Active Mosaic limit reached (${MAX_ACTIVE_MOSAICS_PER_USER}). Revoke an old Mosaic first.`,
        });
      }
      if (created.reason === 'id_conflict') {
        return reply.status(409).send({ error: 'Mosaic ID collision. Please retry.' });
      }
      return reply.status(404).send({ error: 'Account not found.' });
    }

    return reply.status(201).send({
      id: created.mosaic.id,
      byteLength: created.mosaic.byte_length,
      visibility: created.mosaic.visibility,
      createdAt: created.mosaic.created_at,
      expiresAt: created.mosaic.expires_at,
    });
  });

  app.get('/api/mosaics', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const allowed = await enforceUserRateLimit('mosaic-list', authUser.userId, 60, 60, reply);
    if (!allowed) return;

    const rows = await db.listMosaicsForUser(authUser.userId, 100);
    return {
      mosaics: rows.map((row) => ({
        id: row.id,
        byteLength: row.byte_length,
        visibility: row.visibility,
        ownerMetaCiphertext: row.owner_meta_ciphertext,
        ownerMetaNonce: row.owner_meta_nonce,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
      })),
    };
  });

  app.put<{ Params: { id: string } }>('/api/mosaics/:id', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const allowed = await enforceUserRateLimit('mosaic-update', authUser.userId, 40, 60, reply);
    if (!allowed) return;

    const idCheck = MosaicIdSchema.safeParse(request.params.id);
    if (!idCheck.success) {
      return reply.status(400).send({ error: 'Invalid Mosaic ID' });
    }

    const parsed = UpdateMosaicRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
    }

    const hasCiphertext = parsed.data.ciphertext !== undefined || parsed.data.nonce !== undefined;
    if (hasCiphertext && (!parsed.data.ciphertext || !parsed.data.nonce)) {
      return reply.status(400).send({ error: 'Both ciphertext and nonce must be provided together.' });
    }

    const hasOwnerMeta =
      parsed.data.ownerMetaCiphertext !== undefined || parsed.data.ownerMetaNonce !== undefined;
    if (hasOwnerMeta && (!parsed.data.ownerMetaCiphertext || !parsed.data.ownerMetaNonce)) {
      return reply.status(400).send({ error: 'Both ownerMetaCiphertext and ownerMetaNonce must be provided together.' });
    }

    let byteLength: number | undefined;
    if (parsed.data.ciphertext) {
      byteLength = estimateDecodedByteLength(parsed.data.ciphertext);
      if (byteLength <= 0 || byteLength > MAX_MOSAIC_CIPHERTEXT_BYTES) {
        return reply.status(413).send({
          error: `Mosaic exceeds the ${Math.floor(MAX_MOSAIC_CIPHERTEXT_BYTES / 1024)} KiB limit.`,
        });
      }
    }

    if (parsed.data.ownerMetaCiphertext) {
      const ownerMetaBytes = estimateDecodedByteLength(parsed.data.ownerMetaCiphertext);
      if (ownerMetaBytes <= 0 || ownerMetaBytes > MAX_MOSAIC_OWNER_META_BYTES) {
        return reply.status(400).send({ error: 'Invalid Mosaic metadata payload size.' });
      }
    }

    let expiresAt: string | null | undefined;
    if (parsed.data.expiry !== undefined) {
      const expiryMs = EXPIRY_MS_MAP[parsed.data.expiry];
      expiresAt = expiryMs !== null ? new Date(Date.now() + expiryMs).toISOString() : null;
    }

    const updated = await db.updateMosaic({
      userId: authUser.userId,
      id: idCheck.data,
      ...(parsed.data.ciphertext !== undefined ? { ciphertext: parsed.data.ciphertext } : {}),
      ...(parsed.data.nonce !== undefined ? { nonce: parsed.data.nonce } : {}),
      ...(parsed.data.ownerMetaCiphertext !== undefined
        ? { ownerMetaCiphertext: parsed.data.ownerMetaCiphertext }
        : {}),
      ...(parsed.data.ownerMetaNonce !== undefined
        ? { ownerMetaNonce: parsed.data.ownerMetaNonce }
        : {}),
      ...(byteLength !== undefined ? { byteLength } : {}),
      ...(parsed.data.visibility !== undefined ? { visibility: parsed.data.visibility } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });

    if (!updated.ok) {
      if (updated.reason === 'gone') {
        return reply.status(410).send({ error: 'Mosaic is revoked or expired and cannot be updated.' });
      }
      return reply.status(404).send({ error: 'Mosaic not found' });
    }

    return {
      id: idCheck.data,
      byteLength: updated.byteLength,
      visibility: updated.visibility,
      expiresAt: updated.expiresAt,
    };
  });

  app.delete<{ Params: { id: string } }>('/api/mosaics/:id', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const allowed = await enforceUserRateLimit('mosaic-delete', authUser.userId, 30, 60, reply);
    if (!allowed) return;

    const idCheck = MosaicIdSchema.safeParse(request.params.id);
    if (!idCheck.success) {
      return reply.status(400).send({ error: 'Invalid Mosaic ID' });
    }

    const result = await db.revokeMosaic(authUser.userId, idCheck.data);
    if (!result.revoked) {
      return reply.status(404).send({ error: 'Mosaic not found' });
    }

    // Future R2 swap hook: clean up offloaded ciphertext when present.
    if (result.blobKey && blobStorage?.isConfigured) {
      await blobStorage.deleteObject(result.blobKey).catch(() => undefined);
    }

    return { revoked: true };
  });

  // Read endpoint — public Mosaics are open to anyone with the link;
  // private Mosaics require the logged-in owner's Bearer token.
  app.get<{ Params: { id: string } }>('/api/mosaics/:id', async (request, reply) => {
    setPublicMosaicHeaders(reply);

    const ip = request.ip || 'unknown';
    const count = await cache.incrementRateLimit(`rl:mosaic-read:${ip}`, 60);
    if (count > 60) {
      reply.header('Retry-After', '60');
      return reply.status(429).send({ error: 'Too many requests. Please slow down.' });
    }

    const idCheck = MosaicIdSchema.safeParse(request.params.id);
    if (!idCheck.success) {
      return reply.status(404).send({ error: 'not_found' });
    }

    const mosaic = await db.getMosaicById(idCheck.data);
    if (!mosaic) {
      return reply.status(404).send({ error: 'not_found' });
    }

    if (mosaic.revoked_at) {
      return reply.status(410).send({ error: 'gone', reason: 'revoked' });
    }

    if (mosaic.expires_at && Date.parse(mosaic.expires_at) <= Date.now()) {
      return reply.status(410).send({ error: 'gone', reason: 'expired' });
    }

    if (!mosaic.ciphertext || !mosaic.nonce) {
      return reply.status(410).send({ error: 'gone', reason: 'revoked' });
    }

    if (mosaic.visibility === 'private') {
      const authUser = await getAuthenticatedUser(request.headers.authorization);
      if (!authUser || authUser.userId !== mosaic.user_id) {
        return reply.status(403).send({ error: 'private' });
      }
    }

    return {
      version: 1,
      id: mosaic.id,
      visibility: mosaic.visibility,
      ciphertext: mosaic.ciphertext,
      nonce: mosaic.nonce,
      createdAt: mosaic.created_at,
      expiresAt: mosaic.expires_at,
    };
  });
};
