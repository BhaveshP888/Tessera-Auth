import { describe, expect, it } from 'bun:test';
import crypto from 'node:crypto';
import { PostgresDatabase } from '../src/db/postgres.js';
import { runPostgresMigrations } from '../src/db/migrate.js';

const TEST_DATABASE_URL = process.env['TEST_DATABASE_URL'];

// Only run when an isolated test PostgreSQL database is explicitly provided.
// Never point TEST_DATABASE_URL at production data.
const describePg = TEST_DATABASE_URL ? describe : describe.skip;

describePg('PostgreSQL integration (hardening migration)', () => {
  it('runs migrations idempotently and enforces token_version, grace rotation, and changelog quota', async () => {
    await runPostgresMigrations(TEST_DATABASE_URL);
    await runPostgresMigrations(TEST_DATABASE_URL);

    const db = new PostgresDatabase(TEST_DATABASE_URL);
    const userId = crypto.randomUUID();
    const email = `pg-test-${userId}@example.com`;
    try {
      expect(await db.isSchemaReady()).toBe(true);

      const user = await db.createUser({
        id: userId,
        email,
        authKeyHash: 'a'.repeat(64),
        authKeySalt: '',
        wrappedMasterKey: 'wmk',
        wrappedMasterKeyNonce: 'nonce',
      });
      expect(user.token_version).toBe(0);

      expect(await db.incrementTokenVersion(userId)).toBe(1);
      expect((await db.getUserById(userId))?.token_version).toBe(1);

      // Duplicate email (case-insensitive) is rejected by the unique index.
      await expect(
        db.createUser({
          id: crypto.randomUUID(),
          email: email.toUpperCase(),
          authKeyHash: 'b'.repeat(64),
          authKeySalt: '',
          wrappedMasterKey: 'wmk',
          wrappedMasterKeyNonce: 'nonce',
        }),
      ).rejects.toThrow();

      // Grace rotation stores and returns the encrypted grace payload.
      const sessionId = crypto.randomUUID();
      const oldHash = crypto.randomBytes(32).toString('hex');
      const newHash = crypto.randomBytes(32).toString('hex');
      await db.createSession({
        id: sessionId,
        userId,
        deviceId: 'dev-pg',
        refreshTokenHash: oldHash,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      const rotated = await db.rotateSession({
        presentedTokenHash: oldHash,
        newRefreshTokenHash: newHash,
        newExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        graceRefreshTokenEnc: 'enc-payload',
      });
      expect(rotated.status).toBe('rotated');
      const grace = await db.rotateSession({
        presentedTokenHash: oldHash,
        newRefreshTokenHash: crypto.randomBytes(32).toString('hex'),
        newExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      expect(grace).toEqual({
        status: 'grace',
        userId,
        deviceId: 'dev-pg',
        graceRefreshTokenEnc: 'enc-payload',
      });

      // Historical replay revokes the session family.
      const reuse = await db.rotateSession({
        presentedTokenHash: oldHash,
        newRefreshTokenHash: crypto.randomBytes(32).toString('hex'),
        newExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        graceWindowMs: 0,
      });
      expect(reuse.status).toBe('reused');

      // Changelog quota returns quotaExceeded instead of throwing.
      const previousQuota = process.env['SYNC_CHANGELOG_QUOTA_BYTES'];
      process.env['SYNC_CHANGELOG_QUOTA_BYTES'] = '10';
      try {
        const push = await db.appendUserDeltas(userId, [
          {
            id: crypto.randomUUID(),
            entityType: 'bookmark',
            entityId: 'b1',
            deviceId: 'dev-pg',
            lamportTs: 1,
            vectorClock: { 'dev-pg': 1 },
            ciphertext: 'ciphertext-exceeding-quota',
            nonce: 'nonce',
            createdAt: new Date().toISOString(),
          },
        ]);
        expect(push.quotaExceeded).toBe(true);
      } finally {
        if (previousQuota === undefined) delete process.env['SYNC_CHANGELOG_QUOTA_BYTES'];
        else process.env['SYNC_CHANGELOG_QUOTA_BYTES'] = previousQuota;
      }
    } finally {
      await db.deleteUser(userId);
      await db.close();
    }
  }, 30_000);
});
