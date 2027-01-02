import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  deriveRecordKey,
  generateMasterKey,
  resealMosaicWithKey,
  sealMosaic,
  sealMosaicOwnerMeta,
  unsealMosaic,
  unsealMosaicOwnerMeta,
} from '@tessera/core';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { signAccessToken } from '../src/auth/jwt.js';

describe('Mosaics server API', () => {
  let db: TesseraDatabase;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let userAId = '';
  let userBId = '';
  let tokenA = '';
  let tokenB = '';

  beforeEach(async () => {
    process.env['JWT_SECRET'] = 'test-jwt-secret-mosaics-1234567890abcdef';
    db = new TesseraDatabase(':memory:');
    const cache = new MemoryCacheStore();
    app = await buildServer({ db, cache, blobStorage: null, enableMosaics: true });

    const userA = await db.createUser({
      id: 'user-mosaic-a',
      email: 'a@example.com',
      authKeyHash: 'hash-a',
      authKeySalt: 'salt-a',
      wrappedMasterKey: 'wmk-a',
      wrappedMasterKeyNonce: 'nonce-a',
    });
    const userB = await db.createUser({
      id: 'user-mosaic-b',
      email: 'b@example.com',
      authKeyHash: 'hash-b',
      authKeySalt: 'salt-b',
      wrappedMasterKey: 'wmk-b',
      wrappedMasterKeyNonce: 'nonce-b',
    });
    userAId = userA.id;
    userBId = userB.id;

    tokenA = signAccessToken(userAId, 'a@example.com', 'dev-a');
    tokenB = signAccessToken(userBId, 'b@example.com', 'dev-b');
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  const makeSealedPayload = (title: string) => {
    const sealed = sealMosaic({
      version: 1,
      title,
      intro: 'Test intro',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [
        { id: 'b1', type: 'link', url: 'https://example.com', title: 'Example' },
      ],
    });
    if (!sealed.success) throw new Error(sealed.error);
    const masterKey = generateMasterKey();
    const recordKey = deriveRecordKey(masterKey, 'mosaics-owner-meta');
    const ownerMeta = sealMosaicOwnerMeta(recordKey, sealed.data.id, {
      version: 1,
      title,
      shareKey: sealed.data.shareKey,
      isAnonymous: true,
      blockCount: 1,
    });
    return { sealed: sealed.data, recordKey, ownerMeta };
  };

  test('creates, lists, reads publicly with noindex headers, and revokes cleanly', async () => {
    const { sealed, recordKey, ownerMeta } = makeSealedPayload('Top AI Sites');

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/mosaics',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        id: sealed.id,
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
        expiry: '30d',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json<{
      id: string;
      visibility: string;
      expiresAt: string | null;
    }>();
    expect(created.id).toBe(sealed.id);
    expect(created.visibility).toBe('private');
    expect(created.expiresAt).toBeTruthy();

    // Private by default: unauthenticated & other users get 403 private; owner gets 200
    const privUnauth = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
    });
    expect(privUnauth.statusCode).toBe(403);
    expect(privUnauth.json()).toEqual({ error: 'private' });

    const privOther = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(privOther.statusCode).toBe(403);

    const privOwner = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(privOwner.statusCode).toBe(200);

    // Owner toggles visibility to public -> anyone with link can read
    const makePub = await app.inject({
      method: 'PUT',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { visibility: 'public' },
    });
    expect(makePub.statusCode).toBe(200);
    expect(makePub.json<{ visibility: string }>().visibility).toBe('public');

    // Public GET requires no auth and sets strict privacy/crawler headers
    const pubRes = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.headers['cache-control']).toBe('no-store');
    expect(pubRes.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    expect(pubRes.headers['referrer-policy']).toBe('no-referrer');
    expect(pubRes.headers['x-content-type-options']).toBe('nosniff');

    const pubBody = pubRes.json<{
      version: number;
      id: string;
      ciphertext: string;
      nonce: string;
    }>();
    const unsealed = unsealMosaic(
      pubBody.id,
      sealed.shareKey,
      pubBody.ciphertext,
      pubBody.nonce,
    );
    expect(unsealed.success).toBe(true);
    if (unsealed.success) expect(unsealed.data.title).toBe('Top AI Sites');

    // Owner list decrypts title + shareKey
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/mosaics',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json<{
      mosaics: Array<{
        id: string;
        ownerMetaCiphertext: string;
        ownerMetaNonce: string;
        revokedAt: string | null;
      }>;
    }>();
    expect(list.mosaics).toHaveLength(1);
    const meta = unsealMosaicOwnerMeta(
      recordKey,
      list.mosaics[0]!.id,
      list.mosaics[0]!.ownerMetaCiphertext,
      list.mosaics[0]!.ownerMetaNonce,
    );
    expect(meta.success).toBe(true);
    if (meta.success) {
      expect(meta.data.title).toBe('Top AI Sites');
      expect(meta.data.shareKey).toBe(sealed.shareKey);
    }

    // IDOR: user B cannot revoke or update user A's Mosaic
    const idorUpdateRes = await app.inject({
      method: 'PUT',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
      payload: {
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
      },
    });
    expect(idorUpdateRes.statusCode).toBe(404);

    // Owner updates in place keeping same ID & shareKey
    const resealed = resealMosaicWithKey(sealed.id, sealed.shareKey, {
      version: 1,
      title: 'Top AI Sites',
      intro: 'Updated intro',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [
        { id: 'b1', type: 'link', url: 'https://example.com', title: 'Example' },
        { id: 'b2', type: 'link', url: 'https://example.org', title: 'Second' },
      ],
    });
    expect(resealed.success).toBe(true);
    if (!resealed.success) return;
    const updatedOwnerMeta = sealMosaicOwnerMeta(recordKey, sealed.id, {
      version: 1,
      title: 'Top AI Sites',
      shareKey: sealed.shareKey,
      isAnonymous: true,
      blockCount: 2,
    });
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        ciphertext: resealed.data.ciphertext,
        nonce: resealed.data.nonce,
        ownerMetaCiphertext: updatedOwnerMeta.ciphertext,
        ownerMetaNonce: updatedOwnerMeta.nonce,
      },
    });
    expect(updateRes.statusCode).toBe(200);

    const afterUpdatePub = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
    });
    const afterUpdateBody = afterUpdatePub.json<{ ciphertext: string; nonce: string }>();
    const afterUnsealed = unsealMosaic(
      sealed.id,
      sealed.shareKey,
      afterUpdateBody.ciphertext,
      afterUpdateBody.nonce,
    );
    expect(afterUnsealed.success).toBe(true);
    if (afterUnsealed.success) expect(afterUnsealed.data.blocks).toHaveLength(2);

    const idorRes = await app.inject({
      method: 'DELETE',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(idorRes.statusCode).toBe(404);

    // Owner revokes -> ciphertext wiped, public GET returns 410 gone
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(delRes.statusCode).toBe(200);

    const goneRes = await app.inject({
      method: 'GET',
      url: `/api/mosaics/${sealed.id}`,
    });
    expect(goneRes.statusCode).toBe(410);
    expect(goneRes.json()).toEqual({ error: 'gone', reason: 'revoked' });

    // Updating a revoked Mosaic returns 410 Gone
    const updateRevokedRes = await app.inject({
      method: 'PUT',
      url: `/api/mosaics/${sealed.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        ciphertext: resealed.data.ciphertext,
        nonce: resealed.data.nonce,
        ownerMetaCiphertext: updatedOwnerMeta.ciphertext,
        ownerMetaNonce: updatedOwnerMeta.nonce,
      },
    });
    expect(updateRevokedRes.statusCode).toBe(410);

    const dbRow = await db.getMosaicById(sealed.id);
    expect(dbRow?.ciphertext).toBeNull();
    expect(dbRow?.owner_meta_ciphertext).toBeNull();
  });

  test('rejects unauthenticated create/list and returns 410 for expired mosaics', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/mosaics' });
    expect(unauth.statusCode).toBe(401);

    const { sealed, ownerMeta } = makeSealedPayload('Expired List');
    await db.createMosaic({
      id: sealed.id,
      userId: userAId,
      visibility: 'public',
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      ownerMetaCiphertext: ownerMeta.ciphertext,
      ownerMetaNonce: ownerMeta.nonce,
      byteLength: sealed.byteLength,
      expiresAt: '2020-01-01T00:00:00.000Z',
      maxActivePerUser: 50,
    });

    const res = await app.inject({ method: 'GET', url: `/api/mosaics/${sealed.id}` });
    expect(res.statusCode).toBe(410);
    expect(res.json()).toEqual({ error: 'gone', reason: 'expired' });
  });
});
