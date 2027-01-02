import { x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import {
  base64ToUint8Array,
  buildDeltaAad,
  hexToUint8Array,
  uint8ArrayToBase64,
  uint8ArrayToHex,
} from '../crypto/index.js';
import { FULL_ARCHIVE_LIMITS } from './snapshot-codec.js';

const JOB_SALT = new TextEncoder().encode('tessera_archive_job_v1');
const SHARED_SALT = new TextEncoder().encode('tessera_archive_job_seal_v1');
const NONCE_LEN = 24;

export interface DerivedArchiveJobKeypair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  publicKeyHex: string;
}

export type SealArchiveJobResult =
  | {
      success: true;
      ciphertextBytes: Uint8Array;
      workerPublicKeyHex: string;
      sha256: string;
      nonce: string;
      byteLength: number;
      uncompressedBytes: number;
      compression: 'gzip' | 'none';
    }
  | { success: false; error: string };

export type UnsealArchiveJobResult =
  | { success: true; html: string }
  | { success: false; error: string };

/**
 * Deterministically derives a per-job X25519 keypair from the user's account Master Key.
 * Avoids storing or syncing extra private keys while keeping every job strictly isolated.
 */
export function deriveArchiveJobKeypair(
  masterKey: Uint8Array,
  bookmarkId: string,
  jobId: string,
): DerivedArchiveJobKeypair {
  if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
    throw new Error('Master key must be exactly 32 bytes');
  }
  const info = new TextEncoder().encode(`${bookmarkId}:${jobId}`);
  const privateKey = hkdf(sha256, masterKey, JOB_SALT, info, 32);
  const publicKey = x25519.getPublicKey(privateKey);
  return {
    privateKey,
    publicKey,
    publicKeyHex: uint8ArrayToHex(publicKey),
  };
}

function deriveJobCipherKey(
  localPrivateKey: Uint8Array,
  peerPublicKey: Uint8Array,
  jobId: string,
): Uint8Array {
  const shared = x25519.getSharedSecret(localPrivateKey, peerPublicKey);
  try {
    return hkdf(sha256, shared, SHARED_SALT, new TextEncoder().encode(jobId), 32);
  } finally {
    shared.fill(0);
  }
}

async function gzipBytes(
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
    return {
      data: new Uint8Array(await new Response(stream.readable).arrayBuffer()),
      compression: 'gzip',
    };
  } catch {
    return { data: input, compression: 'none' };
  }
}

async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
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
 * Worker-side sealing: compresses HTML and seals it exclusively to the job's
 * ephemeral X25519 recipient public key (the worker retains no decryption key).
 */
export async function sealArchiveJobHtml(
  html: string,
  recipientPublicKeyHex: string,
  jobId: string,
): Promise<SealArchiveJobResult> {
  let recipientPub: Uint8Array;
  try {
    recipientPub = hexToUint8Array(recipientPublicKeyHex);
  } catch {
    return { success: false, error: 'Invalid recipient public key.' };
  }
  if (recipientPub.byteLength !== 32) {
    return { success: false, error: 'Recipient public key must be 32 bytes.' };
  }

  const rawBytes = new TextEncoder().encode(html);
  if (rawBytes.byteLength === 0) {
    return { success: false, error: 'Captured HTML is empty.' };
  }
  if (rawBytes.byteLength > FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES) {
    return { success: false, error: 'Captured HTML exceeds the 12 MB limit.' };
  }

  const { data: payloadBytes, compression } = await gzipBytes(rawBytes);
  const workerPriv = x25519.utils.randomPrivateKey();
  const workerPub = x25519.getPublicKey(workerPriv);
  const cipherKey = deriveJobCipherKey(workerPriv, recipientPub, jobId);
  const nonce = new Uint8Array(NONCE_LEN);
  crypto.getRandomValues(nonce);
  const aad = buildDeltaAad('archive_job', jobId);

  let ciphertextBytes: Uint8Array;
  try {
    ciphertextBytes = xchacha20poly1305(cipherKey, nonce, aad).encrypt(payloadBytes);
  } finally {
    workerPriv.fill(0);
    cipherKey.fill(0);
  }

  return {
    success: true,
    ciphertextBytes,
    workerPublicKeyHex: uint8ArrayToHex(workerPub),
    sha256: uint8ArrayToHex(sha256(ciphertextBytes)),
    nonce: uint8ArrayToBase64(nonce),
    byteLength: ciphertextBytes.byteLength,
    uncompressedBytes: rawBytes.byteLength,
    compression,
  };
}

/**
 * Client-side unsealing: verifies SHA-256, derives the shared key using the
 * user's deterministically re-derived job private key, decrypts, and decompresses.
 */
export async function unsealArchiveJobHtml(
  ciphertextBytes: Uint8Array,
  recipientPrivateKey: Uint8Array,
  workerPublicKeyHex: string,
  jobId: string,
  meta: { sha256: string; nonce: string; compression: 'gzip' | 'none' },
): Promise<UnsealArchiveJobResult> {
  if (recipientPrivateKey.byteLength !== 32) {
    return { success: false, error: 'Recipient private key must be 32 bytes.' };
  }
  const actualSha = uint8ArrayToHex(sha256(ciphertextBytes));
  if (actualSha.toLowerCase() !== meta.sha256.toLowerCase()) {
    return { success: false, error: 'Archive job integrity check failed (SHA-256 mismatch).' };
  }

  let workerPub: Uint8Array;
  let nonce: Uint8Array;
  try {
    workerPub = hexToUint8Array(workerPublicKeyHex);
    nonce = base64ToUint8Array(meta.nonce);
  } catch {
    return { success: false, error: 'Malformed archive job key or nonce.' };
  }
  if (workerPub.byteLength !== 32 || nonce.byteLength !== NONCE_LEN) {
    return { success: false, error: 'Invalid archive job key or nonce length.' };
  }

  const cipherKey = deriveJobCipherKey(recipientPrivateKey, workerPub, jobId);
  const aad = buildDeltaAad('archive_job', jobId);
  let decrypted: Uint8Array;
  try {
    decrypted = xchacha20poly1305(cipherKey, nonce, aad).decrypt(ciphertextBytes);
  } catch {
    return { success: false, error: 'Failed to decrypt completed archive job.' };
  } finally {
    cipherKey.fill(0);
  }

  try {
    const plainBytes = meta.compression === 'gzip' ? await gunzipBytes(decrypted) : decrypted;
    return { success: true, html: new TextDecoder().decode(plainBytes) };
  } catch {
    return { success: false, error: 'Failed to decompress completed archive job.' };
  }
}
