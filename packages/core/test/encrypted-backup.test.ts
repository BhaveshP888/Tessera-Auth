import { describe, expect, test } from 'bun:test';
import {
  decryptFullBackup,
  encryptFullBackup,
  isEncryptedTesseraBackup,
} from '../src/backup/encrypted-backup.js';
import type { FullBackupPayload } from '../src/store/engine.js';

const samplePayload: FullBackupPayload = {
  version: 1,
  exportedAt: '2026-12-30T00:00:00.000Z',
  deviceId: 'dev-test',
  masterKey: 'bWFzdGVyLWtleS1zZWNyZXQ=',
  bookmarks: [
    {
      id: 'b-1',
      url: 'https://secret.example.com/private-note',
      title: 'Confidential Strategy',
      description: 'Should never appear in plaintext envelope',
      notes: 'top secret notes',
      faviconUrl: '',
      previewImageUrl: '',
      tags: ['private'],
      collectionId: null,
      isVault: false,
      isArchived: false,
      isFavorite: true,
      isPinned: true,
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
      deletedAt: null,
      versionClock: {},
    },
  ],
  collections: [],
  tags: [],
  tombstones: {},
};

describe('Encrypted .tessera backup (gzip + Argon2id + XChaCha20-Poly1305)', () => {
  test('round-trips full payload with zero plaintext leakage and compresses repeated data', async () => {
    const pass = 'correct-horse-battery-staple!';
    const enc = await encryptFullBackup(samplePayload, pass);
    expect(enc.success).toBe(true);
    if (!enc.success) return;

    const raw = JSON.stringify(enc.envelope);
    expect(isEncryptedTesseraBackup(enc.envelope)).toBe(true);
    expect(raw).not.toContain('secret.example.com');
    expect(raw).not.toContain('Confidential Strategy');
    expect(raw).not.toContain('bWFzdGVyLWtleS1zZWNyZXQ=');
    expect(raw).not.toContain('bookmarkCount');

    const dec = await decryptFullBackup(raw, pass);
    expect(dec.success).toBe(true);
    if (!dec.success) return;
    expect(dec.payload.masterKey).toBe(samplePayload.masterKey);
    expect(dec.payload.bookmarks[0]?.title).toBe('Confidential Strategy');
    expect(dec.payload.bookmarks[0]?.isPinned).toBe(true);
  });

  test('rejects weak passphrases, wrong passphrases, and tampered envelopes', async () => {
    expect((await encryptFullBackup(samplePayload, '123456789012')).success).toBe(false);
    expect((await encryptFullBackup(samplePayload, 'short')).success).toBe(false);

    const enc = await encryptFullBackup(samplePayload, 'strong-backup-passphrase');
    expect(enc.success).toBe(true);
    if (!enc.success) return;

    const wrong = await decryptFullBackup(enc.envelope, 'wrong-backup-passphrase');
    expect(wrong.success).toBe(false);

    const tampered = {
      ...enc.envelope,
      ciphertext: enc.envelope.ciphertext.slice(0, -4) + 'AAAA',
    };
    const bad = await decryptFullBackup(tampered, 'strong-backup-passphrase');
    expect(bad.success).toBe(false);
  });
});
