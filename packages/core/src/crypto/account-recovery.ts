import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
  uint8ArrayToHex,
} from './keys.js';

const RECOVERY_KEY_BYTES = 20; // 160 bits of entropy (32 base32 chars in 8 groups of 4)
const RECOVERY_KEY_CHARS = 32;
const RECOVERY_PREFIX = 'TESSERA-';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MASTER_KEY_BYTE_LENGTH = 32;
const NONCE_BYTE_LENGTH = 24;

function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

/**
 * Generates a 160-bit Account Recovery Key formatted as
 * `TESSERA-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`.
 */
export function generateAccountRecoveryKey(): string {
  const bytes = new Uint8Array(RECOVERY_KEY_BYTES);
  crypto.getRandomValues(bytes);
  const encoded = encodeBase32(bytes);
  const groups = encoded.match(/.{1,4}/g) ?? [encoded];
  return `${RECOVERY_PREFIX}${groups.join('-')}`;
}

/**
 * Normalizes user-entered Account Recovery Keys (ignores spaces, hyphens, case,
 * and optional `TESSERA-` prefix). Returns null if malformed.
 */
export function normalizeAccountRecoveryKey(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.startsWith('TESSERA')) {
    cleaned = cleaned.slice('TESSERA'.length);
  }
  if (cleaned.length !== RECOVERY_KEY_CHARS) return null;
  if (!/^[A-Z2-7]{32}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Derives a server verification digest (`recoveryKeyHash`) and a local
 * wrapping key (`wrapKey`) from the Account Recovery Key using domain-separated HKDF.
 */
export function deriveAccountRecoveryKeys(rawRecoveryKey: string): {
  recoveryKeyHash: string;
  wrapKey: Uint8Array;
} {
  const normalized = normalizeAccountRecoveryKey(rawRecoveryKey);
  if (!normalized) {
    throw new Error('Invalid Account Recovery Key format.');
  }

  const ikm = new TextEncoder().encode(`tessera-account-recovery-v1:${normalized}`);
  const salt = new TextEncoder().encode('tessera-account-recovery-salt-v1');
  const authKey = hkdf(sha256, ikm, salt, new TextEncoder().encode('recovery-auth-v1'), 32);
  const wrapKey = hkdf(sha256, ikm, salt, new TextEncoder().encode('recovery-wrap-v1'), 32);
  const recoveryKeyHash = uint8ArrayToHex(sha256(authKey));

  return { recoveryKeyHash, wrapKey };
}

export interface WrappedRecoveryEnvelope {
  recoveryWrappedMasterKey: string;
  recoveryWrappedMasterKeyNonce: string;
  recoveryKeyHash: string;
}

/**
 * Wraps the user's 32-byte Master Key with a key derived from the Account Recovery Key.
 */
export function wrapMasterKeyWithRecoveryKey(
  masterKey: Uint8Array,
  rawRecoveryKey: string,
): WrappedRecoveryEnvelope {
  if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== MASTER_KEY_BYTE_LENGTH) {
    throw new Error(`Master key must be exactly ${MASTER_KEY_BYTE_LENGTH} bytes`);
  }
  const { recoveryKeyHash, wrapKey } = deriveAccountRecoveryKeys(rawRecoveryKey);
  try {
    const nonce = new Uint8Array(NONCE_BYTE_LENGTH);
    crypto.getRandomValues(nonce);
    const cipher = xchacha20poly1305(wrapKey, nonce);
    const ciphertext = cipher.encrypt(masterKey);

    return {
      recoveryWrappedMasterKey: uint8ArrayToBase64(ciphertext),
      recoveryWrappedMasterKeyNonce: uint8ArrayToBase64(nonce),
      recoveryKeyHash,
    };
  } finally {
    wrapKey.fill(0);
  }
}

/**
 * Unwraps the user's 32-byte Master Key using their Account Recovery Key.
 */
export function unwrapMasterKeyWithRecoveryKey(
  recoveryWrappedMasterKey: string,
  recoveryWrappedMasterKeyNonce: string,
  rawRecoveryKey: string,
): { masterKey: Uint8Array | null; error: string | null } {
  let wrapKey: Uint8Array | null = null;
  try {
    const derived = deriveAccountRecoveryKeys(rawRecoveryKey);
    wrapKey = derived.wrapKey;
    const ciphertext = base64ToUint8Array(recoveryWrappedMasterKey);
    const nonce = base64ToUint8Array(recoveryWrappedMasterKeyNonce);

    if (nonce.byteLength !== NONCE_BYTE_LENGTH) {
      return { masterKey: null, error: 'Invalid recovery nonce length.' };
    }

    const cipher = xchacha20poly1305(wrapKey, nonce);
    const decrypted = cipher.decrypt(ciphertext);

    if (decrypted.byteLength !== MASTER_KEY_BYTE_LENGTH) {
      return { masterKey: null, error: 'Invalid decrypted master key length.' };
    }

    return { masterKey: decrypted, error: null };
  } catch {
    return { masterKey: null, error: 'Incorrect Account Recovery Key or corrupted recovery envelope.' };
  } finally {
    wrapKey?.fill(0);
  }
}

/**
 * Generates a human-readable emergency recovery kit text file to save offline.
 */
export function serializeAccountEmergencyKit(params: {
  email: string;
  username?: string | null;
  recoveryKey: string;
  createdAt?: string;
}): string {
  const created = params.createdAt || new Date().toISOString();
  const lines = [
    '============================================================',
    '  TESSERA — ZERO-KNOWLEDGE ACCOUNT EMERGENCY RECOVERY KIT',
    '============================================================',
    '',
    `Created:      ${created}`,
    `Email:        ${params.email}`,
    ...(params.username ? [`Username:     @${params.username}`] : []),
    '',
    'Account Recovery Key:',
    `  ${params.recoveryKey}`,
    '',
    'IMPORTANT:',
    '- Store this kit safely offline (password manager or printed).',
    '- Tessera servers never see your password, Master Key, or',
    '  this Recovery Key.',
    '- Use this key + an Email OTP to reset a forgotten password',
    '  WITHOUT losing any encrypted bookmarks.',
    '- Anyone with this key + access to your email can take over',
    '  your account. Rotating the Recovery Key invalidates old kits.',
    '============================================================',
  ];
  return lines.join('\n');
}
