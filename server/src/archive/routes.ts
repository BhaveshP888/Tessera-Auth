import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  CompleteArchiveJobRequestSchema,
  CreateArchiveJobRequestSchema,
  FailArchiveJobRequestSchema,
  MAX_ACTIVE_ARCHIVE_JOBS_PER_USER,
  MAX_ARCHIVE_JOB_ATTEMPTS,
  MAX_BLOB_UPLOAD_BYTES,
  type ArchiveJobRecord,
} from '@tessera/schemas';
import { isPrivateOrLocalTarget } from '@tessera/core';
import type { ITesseraDatabase, DbArchiveJob } from '../db/types.js';
import type { IBlobStorage } from '../storage/r2.js';

export interface ArchiveJobRouteDeps {
  db: ITesseraDatabase;
  blobStorage: IBlobStorage | null;
  getAuthenticatedUser: (authHeader?: string) => Promise<{ userId: string } | null>;
  enforceUserRateLimit: (
    bucket: string,
    userId: string,
    maxRequests: number,
    windowSeconds: number,
    reply: FastifyReply,
  ) => Promise<boolean>;
  workerSecret?: string;
}

function toPublicJobRecord(row: DbArchiveJob): ArchiveJobRecord {
  return {
    id: row.id,
    bookmarkId: row.bookmark_id,
    status: row.status,
    attempts: row.attempts,
    blobKey: row.blob_key,
    sha256: row.sha256,
    nonce: row.nonce,
    workerPublicKeyHex: row.worker_public_key_hex,
    byteLength: row.byte_length,
    uncompressedBytes: row.uncompressed_bytes,
    title: row.title,
    finalUrl: row.final_url,
    compression: row.compression,
    truncatedAssets: row.truncated_assets,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function verifyWorkerSecret(expected: string | undefined, provided: unknown): boolean {
  if (!expected || expected.length < 16 || typeof provided !== 'string') {
    return false;
  }
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

/**
 * Registers Phase 2 full-page archive job queue endpoints.
 * User endpoints require Bearer auth; worker endpoints require constant-time
 * `X-Archive-Worker-Secret` auth and fail closed when unconfigured.
 */
export function registerArchiveJobRoutes(app: FastifyInstance, deps: ArchiveJobRouteDeps): void {
  const { db, blobStorage, getAuthenticatedUser, enforceUserRateLimit } = deps;
  const workerSecret = deps.workerSecret ?? process.env['ARCHIVE_WORKER_SECRET'];

  // --- User-facing endpoints ---

  app.post('/api/archive/jobs', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('archive-job-create', authUser.userId, 20, 60, reply))) {
      return;
    }

    const parsed = CreateArchiveJobRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
    }

    if (isPrivateOrLocalTarget(parsed.data.url)) {
      return reply.status(400).send({ error: 'Cannot archive private or loopback network URLs.' });
    }

    const created = await db.createArchiveJob({
      id: parsed.data.jobId,
      userId: authUser.userId,
      bookmarkId: parsed.data.bookmarkId,
      url: parsed.data.url,
      recipientPublicKeyHex: parsed.data.recipientPublicKeyHex.toLowerCase(),
      maxActivePerUser: MAX_ACTIVE_ARCHIVE_JOBS_PER_USER,
    });

    if (!created.ok) {
      if (created.reason === 'limit_exceeded') {
        return reply.status(429).send({
          error: `Active archive queue limit reached (${MAX_ACTIVE_ARCHIVE_JOBS_PER_USER}). Wait for pending jobs to finish.`,
        });
      }
      if (created.reason === 'id_conflict') {
        return reply.status(409).send({ error: 'Archive job ID already exists.' });
      }
      return reply.status(404).send({ error: 'User not found' });
    }

    return reply.status(201).send({ job: toPublicJobRecord(created.job) });
  });

  app.get('/api/archive/jobs', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('archive-job-list', authUser.userId, 60, 60, reply))) {
      return;
    }
    const rows = await db.listArchiveJobsForUser(authUser.userId, 50);
    return { jobs: rows.map(toPublicJobRecord) };
  });

  app.delete<{ Params: { id: string } }>('/api/archive/jobs/:id', async (request, reply) => {
    const authUser = await getAuthenticatedUser(request.headers.authorization);
    if (!authUser) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!(await enforceUserRateLimit('archive-job-delete', authUser.userId, 60, 60, reply))) {
      return;
    }
    const result = await db.deleteArchiveJob(authUser.userId, request.params.id);
    if (!result.deleted) {
      return reply.status(404).send({ error: 'Archive job not found' });
    }
    return { deleted: true, blobKey: result.blobKey };
  });

  // --- Worker endpoints (fail closed unless ARCHIVE_WORKER_SECRET is configured) ---

  app.post('/api/archive/worker/claim', async (request, reply) => {
    if (!verifyWorkerSecret(workerSecret, request.headers['x-archive-worker-secret'])) {
      return reply.status(401).send({ error: 'Unauthorized worker' });
    }
    const job = await db.claimNextArchiveJob();
    if (!job) {
      return { job: null };
    }
    return {
      job: {
        id: job.id,
        userId: job.user_id,
        bookmarkId: job.bookmark_id,
        url: job.url,
        recipientPublicKeyHex: job.recipient_public_key_hex,
        attempts: job.attempts,
      },
    };
  });

  app.post<{
    Params: { id: string };
    Body: { sha256?: string; byteLength?: number };
  }>('/api/archive/worker/:id/presign-upload', async (request, reply) => {
    if (!verifyWorkerSecret(workerSecret, request.headers['x-archive-worker-secret'])) {
      return reply.status(401).send({ error: 'Unauthorized worker' });
    }
    if (!blobStorage || !blobStorage.isConfigured) {
      return reply.status(503).send({ error: 'Object storage is not configured' });
    }
    const job = await db.getArchiveJobById(request.params.id);
    if (!job || job.status !== 'processing') {
      return reply.status(404).send({ error: 'Active processing job not found' });
    }

    const sha256Hex = typeof request.body?.sha256 === 'string' ? request.body.sha256 : '';
    const byteLength = Number(request.body?.byteLength ?? 0);
    if (
      !/^[0-9a-f]{64}$/i.test(sha256Hex) ||
      !Number.isInteger(byteLength) ||
      byteLength <= 0 ||
      byteLength > MAX_BLOB_UPLOAD_BYTES
    ) {
      return reply.status(400).send({ error: 'Invalid blob upload parameters' });
    }

    const blobKey = `users/${job.user_id}/blobs/archive-${job.id}`;
    const pending = await db.createPendingBlob({
      blobKey,
      userId: job.user_id,
      sha256: sha256Hex.toLowerCase(),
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

    const presigned = blobStorage.presignPut({
      key: blobKey,
      contentLength: byteLength,
      sha256Hex,
      expiresSeconds: 300,
    });

    return {
      blobKey,
      uploadUrl: presigned.url,
      requiredHeaders: presigned.requiredHeaders,
    };
  });

  app.post<{ Params: { id: string } }>('/api/archive/worker/:id/complete', async (request, reply) => {
    if (!verifyWorkerSecret(workerSecret, request.headers['x-archive-worker-secret'])) {
      return reply.status(401).send({ error: 'Unauthorized worker' });
    }
    const parsed = CompleteArchiveJobRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid payload' });
    }

    const job = await db.getArchiveJobById(request.params.id);
    if (!job || job.status !== 'processing') {
      return reply.status(404).send({ error: 'Active processing job not found' });
    }
    if (!parsed.data.blobKey.startsWith(`users/${job.user_id}/blobs/`)) {
      return reply.status(400).send({ error: 'Invalid blob key scope for job user' });
    }

    await db.commitBlobs(job.user_id, [parsed.data.blobKey]);
    const ok = await db.completeArchiveJob({
      id: job.id,
      blobKey: parsed.data.blobKey,
      sha256: parsed.data.sha256.toLowerCase(),
      nonce: parsed.data.nonce,
      workerPublicKeyHex: parsed.data.workerPublicKeyHex.toLowerCase(),
      byteLength: parsed.data.byteLength,
      uncompressedBytes: parsed.data.uncompressedBytes,
      title: parsed.data.title,
      finalUrl: parsed.data.finalUrl,
      compression: parsed.data.compression,
      truncatedAssets: parsed.data.truncatedAssets,
    });
    if (!ok) {
      return reply.status(409).send({ error: 'Job could not be marked completed' });
    }
    return { completed: true };
  });

  app.post<{ Params: { id: string } }>('/api/archive/worker/:id/fail', async (request, reply) => {
    if (!verifyWorkerSecret(workerSecret, request.headers['x-archive-worker-secret'])) {
      return reply.status(401).send({ error: 'Unauthorized worker' });
    }
    const parsed = FailArchiveJobRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid payload' });
    }
    const ok = await db.failArchiveJob({
      id: request.params.id,
      errorMessage: parsed.data.error,
      retryable: parsed.data.retryable,
      maxAttempts: MAX_ARCHIVE_JOB_ATTEMPTS,
    });
    if (!ok) {
      return reply.status(404).send({ error: 'Active processing job not found' });
    }
    return { updated: true };
  });
}
