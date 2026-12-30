import { argon2id } from '@noble/hashes/argon2';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { base64ToUint8Array, uint8ArrayToBase64 } from '../crypto/index.js';
import { generateVaultSalt, isValidSyncPassphrase } from '../crypto/vault.js';
import type { FullBackupPayload } from '../store/engine.js';

export const ENCRYPTED_BACKUP_FORMAT = 'tessera-encrypted-backup' as const;
const ENCRYPTED_BACKUP_VERSION = 1 as const;
const ENCRYPTED_BACKUP_AAD = new TextEncoder().encode('tessera-encrypted-backup:v1');
const NONCE_LEN = 24;
const KDF_T = 2;
const KDF_M = 19456;
const KDF_P = 1;
const KDF_KEY_LEN = 32;
const SALT_LEN = 16;

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: typeof ENCRYPTED_BACKUP_VERSION;
  compression: 'gzip' | 'none';
  kdf: {
    algorithm: 'Argon2id';
    salt: string;
    t: number;
    m: number;
    p: number;
  };
  createdAt: string;
  ciphertext: string;
  nonce: string;
}

export type EncryptBackupResult =
  | { success: true; envelope: EncryptedBackupEnvelope; rawBytes: number; encryptedBytes: number }
  | { success: false; error: string };

export type DecryptBackupResult =
  | { success: true; payload: FullBackupPayload }
  | { success: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Type guard identifying an encrypted `.tessera` backup envelope.
 */
export function isEncryptedTesseraBackup(value: unknown): value is EncryptedBackupEnvelope {
  if (!isRecord(value)) return false;
  const kdf = value['kdf'];
  return (
    value['format'] === ENCRYPTED_BACKUP_FORMAT &&
    value['version'] === ENCRYPTED_BACKUP_VERSION &&
    (value['compression'] === 'gzip' || value['compression'] === 'none') &&
    typeof value['ciphertext'] === 'string' &&
    typeof value['nonce'] === 'string' &&
    isRecord(kdf) &&
    kdf['algorithm'] === 'Argon2id' &&
    typeof kdf['salt'] === 'string' &&
    typeof kdf['t'] === 'number' &&
    typeof kdf['m'] === 'number' &&
    typeof kdf['p'] === 'number'
  );
}

async function compressGzipIfAvailable(
  input: Uint8Array,
): Promise<{ data: Uint8Array; compression: 'gzip' | 'none' }> {
  if (typeof CompressionStream !== 'function') {
    return { data: input, compression: 'none' };
  }
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  await writer.write(copy);
  await writer.close();
  const compressed = new Uint8Array(await new Response(stream.readable).arrayBuffer());
  return { data: compressed, compression: 'gzip' };
}

async function decompressGzip(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress gzip-encrypted backups.');
  }
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  await writer.write(copy);
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

function deriveBackupKey(
  passphrase: string,
  salt: Uint8Array,
  params: { t: number; m: number; p: number },
): Uint8Array {
  const safeT = Math.min(8, Math.max(1, Math.floor(params.t)));
  const safeM = Math.min(262_144, Math.max(8192, Math.floor(params.m)));
  const safeP = Math.min(4, Math.max(1, Math.floor(params.p)));
  return argon2id(new TextEncoder().encode(passphrase), salt, {
    t: safeT,
    m: safeM,
    p: safeP,
    dkLen: KDF_KEY_LEN,
  });
}

/**
 * Compresses (gzip when supported) and encrypts a full Tessera backup payload
 * using Argon2id + XChaCha20-Poly1305 with a user-supplied passphrase.
 * Emits zero plaintext metadata (no bookmark counts, URLs, or Vault info).
 */
export async function encryptFullBackup(
  payload: FullBackupPayload,
  passphrase: string,
  now: Date = new Date(),
): Promise<EncryptBackupResult> {
  if (!isValidSyncPassphrase(passphrase)) {
    return {
      success: false,
      error: 'Backup passphrase must be at least 12 characters and not purely numeric.',
    };
  }

  let key: Uint8Array | null = null;
  try {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
    const { data: plaintextBytes, compression } = await compressGzipIfAvailable(jsonBytes);
    const salt = generateVaultSalt();
    key = deriveBackupKey(passphrase, salt, { t: KDF_T, m: KDF_M, p: KDF_P });
    const nonce = new Uint8Array(NONCE_LEN);
    crypto.getRandomValues(nonce);
    const cipherBytes = xchacha20poly1305(key, nonce, ENCRYPTED_BACKUP_AAD).encrypt(plaintextBytes);
    const envelope: EncryptedBackupEnvelope = {
      format: ENCRYPTED_BACKUP_FORMAT,
      version: ENCRYPTED_BACKUP_VERSION,
      compression,
      kdf: {
        algorithm: 'Argon2id',
        salt: uint8ArrayToBase64(salt),
        t: KDF_T,
        m: KDF_M,
        p: KDF_P,
      },
      createdAt: now.toISOString(),
      ciphertext: uint8ArrayToBase64(cipherBytes),
      nonce: uint8ArrayToBase64(nonce),
    };
    const serialized = JSON.stringify(envelope);
    return {
      success: true,
      envelope,
      rawBytes: jsonBytes.byteLength,
      encryptedBytes: serialized.length,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to encrypt backup.',
    };
  } finally {
    key?.fill(0);
  }
}

/**
 * Decrypts and (if compressed) gunzips a `.tessera` encrypted backup envelope.
 */
export async function decryptFullBackup(
  rawEnvelope: string | unknown,
  passphrase: string,
): Promise<DecryptBackupResult> {
  if (!passphrase) {
    return { success: false, error: 'Enter the backup passphrase to decrypt.' };
  }

  let parsed: unknown = rawEnvelope;
  if (typeof rawEnvelope === 'string') {
    try {
      parsed = JSON.parse(rawEnvelope);
    } catch {
      return { success: false, error: 'Invalid encrypted backup file.' };
    }
  }

  if (!isEncryptedTesseraBackup(parsed)) {
    return { success: false, error: 'Invalid encrypted backup file format.' };
  }

  let salt: Uint8Array;
  try {
    salt = base64ToUint8Array(parsed.kdf.salt);
  } catch {
    return { success: false, error: 'Invalid encrypted backup file.' };
  }
  if (salt.byteLength !== SALT_LEN) {
    return { success: false, error: 'Invalid encrypted backup file.' };
  }

  let key: Uint8Array | null = null;
  try {
    key = deriveBackupKey(passphrase, salt, parsed.kdf);
    const nonceBytes = base64ToUint8Array(parsed.nonce);
    if (nonceBytes.byteLength !== NONCE_LEN) {
      return { success: false, error: 'Wrong passphrase or corrupted backup file.' };
    }
    const cipherBytes = base64ToUint8Array(parsed.ciphertext);
    const decryptedBytes = xchacha20poly1305(key, nonceBytes, ENCRYPTED_BACKUP_AAD).decrypt(
      cipherBytes,
    );
    const plainBytes =
      parsed.compression === 'gzip' ? await decompressGzip(decryptedBytes) : decryptedBytes;
    const payload = JSON.parse(new TextDecoder('utf-8').decode(plainBytes)) as unknown;
    if (!isRecord(payload) || !Array.isArray(payload['bookmarks'])) {
      return { success: false, error: 'Decrypted backup payload is invalid.' };
    }
    return { success: true, payload: payload as unknown as FullBackupPayload };
  } catch {
    return { success: false, error: 'Wrong passphrase or corrupted backup file.' };
  } finally {
    key?.fill(0);
  }
}
