import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import type { FullArchiveMeta } from '@tessera/schemas';
import {
  base64ToUint8Array,
  buildDeltaAad,
  deriveRecordKey,
  uint8ArrayToBase64,
  uint8ArrayToHex,
} from '../crypto/index.js';

export const FULL_ARCHIVE_LIMITS = {
  MAX_ASSET_BYTES: 1_500_000, // 1.5 MB per image / stylesheet asset
  MAX_FONT_BYTES: 300_000, // 300 KB per inlined font (.woff2)
  MAX_HTML_BYTES: 12_000_000, // 12 MB uncompressed HTML ceiling
  ASSET_TIMEOUT_MS: 6_000,
  CAPTURE_BUDGET_MS: 20_000,
} as const;

const NONCE_BYTE_LENGTH = 24;

export interface EncryptFullArchiveOptions {
  finalUrl?: string;
  title?: string;
  source: FullArchiveMeta['source'];
  storage?: FullArchiveMeta['storage'];
  blobKey?: string;
  truncatedAssets?: number;
  now?: Date;
}

export type EncryptFullArchiveResult =
  | { success: true; ciphertextBytes: Uint8Array; meta: FullArchiveMeta }
  | { success: false; error: string };

export type DecryptFullArchiveResult =
  | { success: true; html: string }
  | { success: false; error: string };

async function compressGzip(
  input: Uint8Array,
): Promise<{ data: Uint8Array; compression: 'gzip' | 'none' }> {
  if (typeof CompressionStream !== 'function') {
    return { data: input, compression: 'none' };
  }
  try {
    const stream = new CompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    await writer.write(copy);
    await writer.close();
    const compressed = new Uint8Array(await new Response(stream.readable).arrayBuffer());
    return { data: compressed, compression: 'gzip' };
  } catch {
    return { data: input, compression: 'none' };
  }
}

async function decompressGzip(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress gzipped archives.');
  }
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  await writer.write(copy);
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/**
 * Compresses (gzip when supported) and encrypts a sanitized full-page HTML snapshot
 * directly as raw binary ciphertext (no double base64 JSON inflation).
 */
export async function encryptFullArchiveHtml(
  html: string,
  encryptionKey: Uint8Array,
  bookmarkId: string,
  options: EncryptFullArchiveOptions,
): Promise<EncryptFullArchiveResult> {
  if (!(encryptionKey instanceof Uint8Array) || encryptionKey.byteLength !== 32) {
    return { success: false, error: 'Encryption key must be exactly 32 bytes.' };
  }
  if (!bookmarkId) {
    return { success: false, error: 'Bookmark ID is required.' };
  }

  const rawBytes = new TextEncoder().encode(html);
  if (rawBytes.byteLength === 0) {
    return { success: false, error: 'Archive HTML is empty.' };
  }
  if (rawBytes.byteLength > FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES) {
    return {
      success: false,
      error: `Archive exceeds the ${Math.round(FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES / 1_000_000)} MB uncompressed limit.`,
    };
  }

  const { data: payloadBytes, compression } = await compressGzip(rawBytes);
  const recordKey = deriveRecordKey(encryptionKey, `${bookmarkId}:full_archive`);
  const nonce = new Uint8Array(NONCE_BYTE_LENGTH);
  crypto.getRandomValues(nonce);
  const aad = buildDeltaAad('full_archive', bookmarkId);

  let ciphertextBytes: Uint8Array;
  try {
    ciphertextBytes = xchacha20poly1305(recordKey, nonce, aad).encrypt(payloadBytes);
  } finally {
    recordKey.fill(0);
  }

  const sha256Hex = uint8ArrayToHex(sha256(ciphertextBytes));
  const meta: FullArchiveMeta = {
    archivedAt: (options.now ?? new Date()).toISOString(),
    finalUrl: options.finalUrl ?? '',
    title: (options.title ?? '').slice(0, 512),
    byteLength: ciphertextBytes.byteLength,
    uncompressedBytes: rawBytes.byteLength,
    sha256: sha256Hex,
    nonce: uint8ArrayToBase64(nonce),
    storage: options.storage ?? 'local',
    ...(options.blobKey ? { blobKey: options.blobKey } : {}),
    ...(options.truncatedAssets && options.truncatedAssets > 0
      ? { truncatedAssets: options.truncatedAssets }
      : {}),
    source: options.source,
    compression,
  };

  return { success: true, ciphertextBytes, meta };
}

/**
 * Verifies SHA-256 integrity, decrypts raw binary ciphertext with AAD binding,
 * and gunzips back to sanitized HTML.
 */
export async function decryptFullArchiveHtml(
  ciphertextBytes: Uint8Array,
  encryptionKey: Uint8Array,
  bookmarkId: string,
  meta: Pick<FullArchiveMeta, 'sha256' | 'nonce' | 'compression'>,
): Promise<DecryptFullArchiveResult> {
  if (!(encryptionKey instanceof Uint8Array) || encryptionKey.byteLength !== 32) {
    return { success: false, error: 'Encryption key must be exactly 32 bytes.' };
  }
  if (!bookmarkId || !(ciphertextBytes instanceof Uint8Array) || ciphertextBytes.byteLength === 0) {
    return { success: false, error: 'Archive payload is missing or corrupted.' };
  }

  const actualHash = uint8ArrayToHex(sha256(ciphertextBytes));
  if (actualHash.toLowerCase() !== meta.sha256.toLowerCase()) {
    return { success: false, error: 'Archive integrity check failed (SHA-256 mismatch).' };
  }

  let nonce: Uint8Array;
  try {
    nonce = base64ToUint8Array(meta.nonce);
  } catch {
    return { success: false, error: 'Invalid archive encryption nonce.' };
  }
  if (nonce.byteLength !== NONCE_BYTE_LENGTH) {
    return { success: false, error: 'Invalid archive encryption nonce length.' };
  }

  const recordKey = deriveRecordKey(encryptionKey, `${bookmarkId}:full_archive`);
  const aad = buildDeltaAad('full_archive', bookmarkId);

  let decrypted: Uint8Array;
  try {
    decrypted = xchacha20poly1305(recordKey, nonce, aad).decrypt(ciphertextBytes);
  } catch {
    return {
      success: false,
      error: 'Unable to decrypt archive. It may be corrupted or locked with a different key.',
    };
  } finally {
    recordKey.fill(0);
  }

  try {
    const plainBytes =
      meta.compression === 'gzip' ? await decompressGzip(decrypted) : decrypted;
    return { success: true, html: new TextDecoder().decode(plainBytes) };
  } catch {
    return { success: false, error: 'Failed to decompress archive snapshot.' };
  }
}

export function formatArchiveBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
