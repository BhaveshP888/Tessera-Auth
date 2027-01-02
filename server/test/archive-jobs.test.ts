import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  deriveArchiveJobKeypair,
  generateMasterKey,
  SNAPSHOT_VIEWER_CSP,
  unsealArchiveJobHtml,
} from '@tessera/core';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { runOneArchiveJob } from '../src/archive/worker.js';
import type { IBlobStorage } from '../src/storage/r2.js';

const WORKER_SECRET = 'test-archive-worker-secret-min-32-chars!!';

describe('Phase 2 — Archive Job Queue & Sealed Worker', () => {
  let db: TesseraDatabase;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let userAId = '';
  let userBId = '';
  let tokenA = '';
  let tokenB = '';
  const storedObjects = new Map<string, Uint8Array>();

  const mockBlobStorage: IBlobStorage = {
    isConfigured: true,
    presignPut: ({ key }) => ({
      url: `https://r2-mock.local/upload/${encodeURIComponent(key)}`,
      requiredHeaders: {},
    }),
    presignGet: ({ key }) => `https://r2-mock.local/download/${encodeURIComponent(key)}`,
    headObject: async (key) => {
      const data = storedObjects.get(key);
      return data ? { exists: true, contentLength: data.byteLength } : { exists: false };
    },
    deleteObjects: async (keys) => {
      for (const k of keys) storedObjects.delete(k);
    },
  };

  beforeEach(async () => {
    process.env['JWT_SECRET'] = 'test-jwt-secret-archive-jobs-1234567890abcdef';
    storedObjects.clear();
    db = new TesseraDatabase(':memory:');
    app = await buildServer({
      db,
      cache: new MemoryCacheStore(),
      blobStorage: mockBlobStorage,
      enableArchiveQueue: true,
      archiveWorkerSecret: WORKER_SECRET,
    });

    const userA = await db.createUser({
      id: 'user-arch-a',
      email: 'arch-a@example.com',
      authKeyHash: 'hash-a',
      authKeySalt: 'salt-a',
      wrappedMasterKey: 'wmk-a',
      wrappedMasterKeyNonce: 'n-a',
    });
    const userB = await db.createUser({
      id: 'user-arch-b',
      email: 'arch-b@example.com',
      authKeyHash: 'hash-b',
      authKeySalt: 'salt-b',
      wrappedMasterKey: 'wmk-b',
      wrappedMasterKeyNonce: 'n-b',
    });
    userAId = userA.id;
    userBId = userB.id;
    tokenA = signAccessToken(userAId, userA.email, 'dev-arch-a');
    tokenB = signAccessToken(userBId, userB.email, 'dev-arch-b');
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  test('runs full zero-knowledge sealed handoff from queue -> worker -> R2 -> client decrypt', async () => {
    const masterKeyA = generateMasterKey();
    const masterKeyB = generateMasterKey();
    const jobId = 'arch-job-e2e-001';
    const bookmarkId = 'bm-cloud-1';
    const keypairA = deriveArchiveJobKeypair(masterKeyA, bookmarkId, jobId);

    // 1. User A queues job with ephemeral X25519 public key only (no master key leaves client).
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/archive/jobs',
      headers: { Authorization: `Bearer ${tokenA}` },
      payload: {
        jobId,
        bookmarkId,
        url: 'https://example.com/deep-article',
        recipientPublicKeyHex: keypairA.publicKeyHex,
      },
    });
    expect(createRes.statusCode).toBe(201);

    // 2. Rejects SSRF private URLs and unauthorized worker claims.
    const ssrfRes = await app.inject({
      method: 'POST',
      url: '/api/archive/jobs',
      headers: { Authorization: `Bearer ${tokenA}` },
      payload: {
        jobId: 'arch-job-ssrf-001',
        bookmarkId: 'bm-ssrf',
        url: 'http://127.0.0.1:8080/internal',
        recipientPublicKeyHex: keypairA.publicKeyHex,
      },
    });
    expect(ssrfRes.statusCode).toBe(400);

    const badWorker = await app.inject({
      method: 'POST',
      url: '/api/archive/worker/claim',
      headers: { 'X-Archive-Worker-Secret': 'wrong-secret' },
      payload: {},
    });
    expect(badWorker.statusCode).toBe(401);

    // 3. Cross-user IDOR guard: User B cannot delete User A's job.
    const idorRes = await app.inject({
      method: 'DELETE',
      url: `/api/archive/jobs/${jobId}`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(idorRes.statusCode).toBe(404);

    // 4. Worker runner processes the job via Fastify inject + mock R2 PUT.
    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith('https://r2-mock.local/upload/')) {
        const key = decodeURIComponent(urlStr.replace('https://r2-mock.local/upload/', ''));
        const bodyBuf = init?.body as Uint8Array;
        storedObjects.set(key, new Uint8Array(bodyBuf));
        return new Response('', { status: 200 });
      }
      const parsed = new URL(urlStr);
      const injectRes = await app.inject({
        method: (init?.method as 'GET' | 'POST' | 'PUT' | 'DELETE') ?? 'GET',
        url: parsed.pathname + parsed.search,
        headers: (init?.headers as Record<string, string>) ?? {},
        payload: init?.body ? String(init.body) : undefined,
      });
      return new Response(injectRes.body, {
        status: injectRes.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const workerResult = await runOneArchiveJob({
      apiBaseUrl: 'https://api.test.local',
      workerSecret: WORKER_SECRET,
      fetchFn: mockFetch,
      capturePage: async () => ({
        html: '<html><head><script>alert(1)</script></head><body><h1>Cloud Archived!</h1></body></html>',
        title: 'Deep Article',
        finalUrl: 'https://example.com/deep-article',
      }),
    });
    expect(workerResult.processed).toBe(true);
    expect(workerResult.status).toBe('completed');

    // 5. Raw URL is wiped from DB immediately upon completion.
    const rawRow = await db.getArchiveJobById(jobId);
    expect(rawRow?.status).toBe('completed');
    expect(rawRow?.url).toBe('');
    expect(rawRow?.blob_key).toBeTruthy();

    // 6. Ciphertext in R2 contains zero plaintext HTML.
    const ciphertext = storedObjects.get(rawRow!.blob_key!)!;
    expect(ciphertext).toBeDefined();
    expect(new TextDecoder().decode(ciphertext)).not.toContain('Cloud Archived!');

    // 7. User A re-derives exact same job keypair from masterKey and decrypts cleanly.
    const redrivedA = deriveArchiveJobKeypair(masterKeyA, bookmarkId, jobId);
    const decrypted = await unsealArchiveJobHtml(
      ciphertext,
      redrivedA.privateKey,
      rawRow!.worker_public_key_hex!,
      jobId,
      {
        sha256: rawRow!.sha256!,
        nonce: rawRow!.nonce!,
        compression: rawRow!.compression!,
      },
    );
    expect(decrypted.success).toBe(true);
    if (decrypted.success) {
      expect(decrypted.html).toContain('Cloud Archived!');
      expect(decrypted.html).toContain(SNAPSHOT_VIEWER_CSP);
      expect(decrypted.html).not.toContain('<script>');
    }

    // 8. User B's masterKey cannot decrypt User A's sealed archive.
    const keypairB = deriveArchiveJobKeypair(masterKeyB, bookmarkId, jobId);
    const wrongUserDecrypt = await unsealArchiveJobHtml(
      ciphertext,
      keypairB.privateKey,
      rawRow!.worker_public_key_hex!,
      jobId,
      {
        sha256: rawRow!.sha256!,
        nonce: rawRow!.nonce!,
        compression: rawRow!.compression!,
      },
    );
    expect(wrongUserDecrypt.success).toBe(false);
  });
});
