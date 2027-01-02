import { argon2id } from '@noble/hashes/argon2';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import {
  base64ToUint8Array,
  uint8ArrayToBase64,
  uint8ArrayToHex,
} from './keys.js';
import {
  PIN_REGEX,
  type VaultArgon2Params,
  type VaultConfig,
  type VaultUnlockMode,
} from '@tessera/schemas';

export const VAULT_PIN_PBKDF2_ITERATIONS = 120_000;
export const VAULT_PASSPHRASE_PBKDF2_ITERATIONS = 210_000;
export const VAULT_SECRET_HASH_PBKDF2_ITERATIONS = 600_000;

/**
 * Default OWASP-aligned Argon2id parameters for Private Vault v2 (19 MiB, t=2, p=1).
 * Matches the parameters used by encrypted `.tessera` backups.
 */
export const DEFAULT_VAULT_ARGON2_PARAMS: Readonly<VaultArgon2Params> = {
  t: 2,
  m: 19_456,
  p: 1,
};

const SALT_BYTE_LENGTH = 16;
const VAULT_KEY_BYTE_LENGTH = 32;
const NONCE_BYTE_LENGTH = 24;

export interface VaultPasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too short' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  entropyBits: number;
  isAcceptable: boolean;
  checks: {
    minLength: boolean;
    notNumericOnly: boolean;
    mixedCase: boolean;
    hasNumberOrSymbol: boolean;
    isLong: boolean;
  };
}

/**
 * Validates that a string is a 7-digit numeric PIN.
 */
export const isValidPin = (pin: string): boolean => {
  return PIN_REGEX.test(pin.trim());
};

/**
 * Validates that a passphrase/password is at least 12 characters and not purely numeric.
 */
export const isValidSyncPassphrase = (passphrase: string): boolean => {
  const trimmed = passphrase.trim();
  if (trimmed.length < 12) return false;
  if (/^\d+$/.test(trimmed)) return false;
  return true;
};

/**
 * Validates a Private Vault unlock password (same minimum entropy floor as sync passphrases).
 */
export const isValidVaultPassword = isValidSyncPassphrase;

/**
 * Validates a Vault secret according to its configured unlock mode.
 */
export const isValidVaultSecret = (secret: string, mode: VaultUnlockMode): boolean => {
  return mode === 'password' ? isValidVaultPassword(secret) : isValidPin(secret);
};

/**
 * Resolves the effective unlock mode for a VaultConfig (legacy configs default to 'pin').
 */
export const getVaultUnlockMode = (config?: Pick<VaultConfig, 'unlockMode'> | null): VaultUnlockMode => {
  return config?.unlockMode === 'password' ? 'password' : 'pin';
};

/**
 * Returns true if the vault configuration uses the v2 Argon2id KDF.
 */
export const isVaultArgon2Config = (
  config?: Pick<VaultConfig, 'kdfVersion' | 'kdfAlgorithm'> | null,
): boolean => {
  return config?.kdfVersion === 2 && config?.kdfAlgorithm === 'argon2id';
};

/**
 * Returns a human-readable, accurate description of the vault's active KDF.
 */
export const formatVaultKdfLabel = (
  config?: Pick<VaultConfig, 'kdfVersion' | 'kdfAlgorithm' | 'kdfParams' | 'unlockMode'> | null,
): string => {
  if (isVaultArgon2Config(config)) {
    const mib = Math.round((config?.kdfParams?.m ?? DEFAULT_VAULT_ARGON2_PARAMS.m) / 1024);
    const t = config?.kdfParams?.t ?? DEFAULT_VAULT_ARGON2_PARAMS.t;
    return `Argon2id (${mib} MiB, t=${t})`;
  }
  const rounds = getVaultUnlockMode(config) === 'password'
    ? VAULT_PASSPHRASE_PBKDF2_ITERATIONS
    : VAULT_PIN_PBKDF2_ITERATIONS;
  return `PBKDF2-SHA256 (${Math.round(rounds / 1000)}k rounds)`;
};

/**
 * Evaluates password/passphrase strength using pool-based entropy + length guidance.
 * Favors length and unpredictability over rigid symbol checklists (NIST SP 800-63B).
 */
export const evaluateVaultPasswordStrength = (password: string): VaultPasswordStrength => {
  const trimmed = password.trim();
  const minLength = trimmed.length >= 12;
  const notNumericOnly = trimmed.length > 0 && !/^\d+$/.test(trimmed);
  const hasLower = /[a-z]/.test(trimmed);
  const hasUpper = /[A-Z]/.test(trimmed);
  const mixedCase = hasLower && hasUpper;
  const hasDigits = /\d/.test(trimmed);
  const hasSymbols = /[^a-zA-Z0-9\s]/.test(trimmed);
  const hasSpaces = /\s/.test(trimmed);
  const hasNumberOrSymbol = hasDigits || hasSymbols;
  const isLong = trimmed.length >= 16;

  let charsetSize = 0;
  if (hasLower) charsetSize += 26;
  if (hasUpper) charsetSize += 26;
  if (hasDigits) charsetSize += 10;
  if (hasSymbols) charsetSize += 32;
  if (hasSpaces) charsetSize += 1;

  const uniqueRatio = trimmed.length > 0 ? new Set(trimmed).size / trimmed.length : 0;
  const rawEntropy =
    trimmed.length > 0 && charsetSize > 0
      ? trimmed.length * Math.log2(charsetSize)
      : 0;
  // Slightly discount highly repetitive inputs (e.g. "aaaaaaaaaaaa").
  const penalty = uniqueRatio < 0.35 ? 0.45 : uniqueRatio < 0.55 ? 0.75 : 1;
  const entropyBits = Math.round(rawEntropy * penalty);
  const isAcceptable = minLength && notNumericOnly;

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let label: VaultPasswordStrength['label'] = 'Too short';

  if (trimmed.length === 0 || !minLength) {
    score = 0;
    label = 'Too short';
  } else if (!notNumericOnly || entropyBits < 45) {
    score = 1;
    label = 'Weak';
  } else if (entropyBits < 62) {
    score = 2;
    label = 'Fair';
  } else if (entropyBits < 82) {
    score = 3;
    label = 'Strong';
  } else {
    score = 4;
    label = 'Very strong';
  }

  return {
    score,
    label,
    entropyBits,
    isAcceptable,
    checks: {
      minLength,
      notNumericOnly,
      mixedCase,
      hasNumberOrSymbol,
      isLong,
    },
  };
};

/**
 * Clamps persisted Argon2id parameters to safe bounds to prevent memory-exhaustion DoS
 * from malformed or tampered config objects.
 */
export const sanitizeVaultArgon2Params = (
  params?: Partial<VaultArgon2Params> | null,
): VaultArgon2Params => ({
  t: Math.min(8, Math.max(1, Math.floor(params?.t ?? DEFAULT_VAULT_ARGON2_PARAMS.t))),
  m: Math.min(262_144, Math.max(8_192, Math.floor(params?.m ?? DEFAULT_VAULT_ARGON2_PARAMS.m))),
  p: Math.min(4, Math.max(1, Math.floor(params?.p ?? DEFAULT_VAULT_ARGON2_PARAMS.p))),
});

/**
 * Generates a random 16-byte salt for PIN or passphrase key derivation.
 */
export const generateVaultSalt = (): Uint8Array => {
  const salt = new Uint8Array(SALT_BYTE_LENGTH);
  crypto.getRandomValues(salt);
  return salt;
};

/**
 * Generates a fresh 256-bit Vault Master Key.
 */
export const generateVaultMasterKey = (): Uint8Array => {
  const key = new Uint8Array(VAULT_KEY_BYTE_LENGTH);
  crypto.getRandomValues(key);
  return key;
};

export type Argon2idAsyncRunner = (
  secret: string,
  salt: Uint8Array,
  mode: VaultUnlockMode,
  params: VaultArgon2Params,
) => Promise<Uint8Array>;

let customArgon2idAsyncRunner: Argon2idAsyncRunner | null = null;

/**
 * Registers an off-main-thread Argon2id runner (e.g. a Web Worker in browser clients).
 * Pass `null` to restore the synchronous pure-JS fallback.
 */
export const setArgon2idAsyncRunner = (runner: Argon2idAsyncRunner | null): void => {
  customArgon2idAsyncRunner = runner;
};

/**
 * Derives a 256-bit Key Encryption Key (KEK) using Argon2id with domain separation.
 * Used for all v2 Vault unlock secrets (both Strong Password and optional 7-digit PIN).
 */
export const deriveVaultKekArgon2id = (
  secret: string,
  salt: Uint8Array,
  mode: VaultUnlockMode,
  params?: Partial<VaultArgon2Params> | null,
): Uint8Array => {
  if (!isValidVaultSecret(secret, mode)) {
    throw new Error(
      mode === 'password'
        ? 'Vault password must be at least 12 characters long and not purely numeric'
        : 'PIN must be exactly 7 numeric digits',
    );
  }
  const safeParams = sanitizeVaultArgon2Params(params);
  const domainInput = new TextEncoder().encode(`tessera_vault_v2:${mode}:${secret}`);
  return argon2id(domainInput, salt, {
    t: safeParams.t,
    m: safeParams.m,
    p: safeParams.p,
    dkLen: VAULT_KEY_BYTE_LENGTH,
  });
};

/**
 * Async Argon2id KDF wrapper that delegates to a registered Web Worker runner when
 * available, falling back cleanly to pure-JS execution in tests or restricted browsers.
 */
export const deriveVaultKekArgon2idAsync = async (
  secret: string,
  salt: Uint8Array,
  mode: VaultUnlockMode,
  params?: Partial<VaultArgon2Params> | null,
): Promise<Uint8Array> => {
  if (!isValidVaultSecret(secret, mode)) {
    throw new Error(
      mode === 'password'
        ? 'Vault password must be at least 12 characters long and not purely numeric'
        : 'PIN must be exactly 7 numeric digits',
    );
  }
  const safeParams = sanitizeVaultArgon2Params(params);
  if (customArgon2idAsyncRunner) {
    try {
      const derived = await customArgon2idAsyncRunner(secret, salt, mode, safeParams);
      if (derived instanceof Uint8Array && derived.byteLength === VAULT_KEY_BYTE_LENGTH) {
        return derived;
      }
    } catch {
      // Fall back cleanly to synchronous derivation if the worker fails or is blocked.
    }
  }
  return deriveVaultKekArgon2id(secret, salt, mode, safeParams);
};

/**
 * Derives a 256-bit Key Encryption Key (KEK) from a 7-digit PIN using legacy PBKDF2-SHA256 (120k rounds).
 * Kept for backward-compatible unlocking of v1 Vault configurations.
 */
export const derivePinKey = (pin: string, salt: Uint8Array): Uint8Array => {
  if (!isValidPin(pin)) {
    throw new Error('PIN must be exactly 7 numeric digits');
  }
  const pinBytes = new TextEncoder().encode(pin);
  return pbkdf2(sha256, pinBytes, salt, { c: VAULT_PIN_PBKDF2_ITERATIONS, dkLen: 32 });
};

/**
 * Helper to run PBKDF2 with Web Crypto API if available, falling back to noble.
 */
async function pbkdf2Async(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLen = 32,
): Promise<Uint8Array> {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    try {
      const key = await globalThis.crypto.subtle.importKey(
        'raw',
        passwordBytes as unknown as BufferSource,
        { name: 'PBKDF2' },
        false,
        ['deriveBits'],
      );
      const bits = await globalThis.crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: salt as unknown as BufferSource,
          iterations,
          hash: 'SHA-256',
        },
        key,
        dkLen * 8,
      );
      return new Uint8Array(bits);
    } catch {
      return pbkdf2(sha256, passwordBytes, salt, { c: iterations, dkLen });
    }
  }
  return pbkdf2(sha256, passwordBytes, salt, { c: iterations, dkLen });
}

/**
 * Asynchronous hardware-accelerated version of legacy derivePinKey (PBKDF2-SHA256, 120k rounds).
 */
export const derivePinKeyAsync = async (pin: string, salt: Uint8Array): Promise<Uint8Array> => {
  if (!isValidPin(pin)) {
    throw new Error('PIN must be exactly 7 numeric digits');
  }
  const pinBytes = new TextEncoder().encode(pin);
  return pbkdf2Async(pinBytes, salt, VAULT_PIN_PBKDF2_ITERATIONS, 32);
};

/**
 * Derives a 256-bit Key Encryption Key (KEK) from a strong sync passphrase using PBKDF2-SHA256 (210k rounds).
 * Used by Recovery Kit v1 and legacy v1 passphrase envelopes.
 */
export const derivePassphraseKey = (passphrase: string, salt: Uint8Array): Uint8Array => {
  if (!isValidSyncPassphrase(passphrase)) {
    throw new Error('Passphrase must be at least 12 characters long and not purely numeric');
  }
  const passBytes = new TextEncoder().encode(passphrase);
  return pbkdf2(sha256, passBytes, salt, { c: VAULT_PASSPHRASE_PBKDF2_ITERATIONS, dkLen: 32 });
};

/**
 * Asynchronous hardware-accelerated version of derivePassphraseKey using Web Crypto API.
 */
export const derivePassphraseKeyAsync = async (
  passphrase: string,
  salt: Uint8Array,
): Promise<Uint8Array> => {
  if (!isValidSyncPassphrase(passphrase)) {
    throw new Error('Passphrase must be at least 12 characters long and not purely numeric');
  }
  const passBytes = new TextEncoder().encode(passphrase);
  return pbkdf2Async(passBytes, salt, VAULT_PASSPHRASE_PBKDF2_ITERATIONS, 32);
};

/**
 * Derives a domain-separated 16-byte sync salt deterministically from the 256-bit account Master Key
 * so paired devices can derive the exact same v2 synced Vault Key without exposing raw Master Key bytes.
 */
export const deriveDeterministicSyncSalt = (masterKey: Uint8Array): Uint8Array => {
  if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== VAULT_KEY_BYTE_LENGTH) {
    throw new Error('Master key must be exactly 32 bytes');
  }
  const prefix = new TextEncoder().encode('tessera_vault_sync_salt_v2:');
  const combined = new Uint8Array(prefix.byteLength + masterKey.byteLength);
  combined.set(prefix, 0);
  combined.set(masterKey, prefix.byteLength);
  try {
    return sha256(combined).slice(0, SALT_BYTE_LENGTH);
  } finally {
    combined.fill(0);
  }
};

/**
 * Derives a deterministic v2 Vault Master Key using Argon2id and a domain-separated salt.
 * Accepts an explicit random salt when persisted in VaultConfig, or derives a domain-separated
 * salt from the shared 256-bit account Master Key so cross-device restore works without extra state.
 */
export const deriveVaultMasterKeyFromPassphraseV2 = (
  passphrase: string,
  masterKey: Uint8Array,
  explicitSalt?: Uint8Array,
  params?: Partial<VaultArgon2Params> | null,
): Uint8Array => {
  if (!isValidSyncPassphrase(passphrase)) {
    throw new Error('Passphrase must be at least 12 characters long and not purely numeric');
  }
  const safeParams = sanitizeVaultArgon2Params(params);
  const salt =
    explicitSalt && explicitSalt.byteLength === SALT_BYTE_LENGTH
      ? explicitSalt
      : deriveDeterministicSyncSalt(masterKey);
  const passBytes = new TextEncoder().encode(`tessera_vault_v2:sync:${passphrase}`);
  return argon2id(passBytes, salt, {
    t: safeParams.t,
    m: safeParams.m,
    p: safeParams.p,
    dkLen: VAULT_KEY_BYTE_LENGTH,
  });
};

/**
 * Derives a deterministic legacy v1 Vault Master Key using PBKDF2-SHA256 (210k rounds).
 * Kept strictly for backward compatibility with pre-Argon2id synced vaults.
 */
export const deriveVaultMasterKeyFromPassphrase = (
  passphrase: string,
  masterKey: Uint8Array,
): Uint8Array => {
  if (!isValidSyncPassphrase(passphrase)) {
    throw new Error('Passphrase must be at least 12 characters long and not purely numeric');
  }
  const passBytes = new TextEncoder().encode(`tessera_vault_v1:${passphrase}`);
  const salt = masterKey.slice(0, 16);
  return pbkdf2(sha256, passBytes, salt, { c: VAULT_PASSPHRASE_PBKDF2_ITERATIONS, dkLen: 32 });
};

/**
 * Asynchronous hardware-accelerated version of legacy deriveVaultMasterKeyFromPassphrase (PBKDF2-SHA256, 210k rounds).
 */
export const deriveVaultMasterKeyFromPassphraseAsync = async (
  passphrase: string,
  masterKey: Uint8Array,
): Promise<Uint8Array> => {
  if (!isValidSyncPassphrase(passphrase)) {
    throw new Error('Passphrase must be at least 12 characters long and not purely numeric');
  }
  const passBytes = new TextEncoder().encode(`tessera_vault_v1:${passphrase}`);
  const salt = masterKey.slice(0, 16);
  return pbkdf2Async(passBytes, salt, VAULT_PASSPHRASE_PBKDF2_ITERATIONS, 32);
};

/**
 * Computes a verification hash using PBKDF2-SHA256 (600k rounds).
 * @deprecated VaultSessionManager verifies secrets via XChaCha20-Poly1305 AEAD tag and stores no verifier hash.
 */
export const computeSecretHash = (secret: string, salt: Uint8Array): string => {
  const bytes = new TextEncoder().encode(secret);
  const derived = pbkdf2(sha256, bytes, salt, { c: VAULT_SECRET_HASH_PBKDF2_ITERATIONS, dkLen: 32 });
  return uint8ArrayToHex(derived);
};

/**
 * Asynchronous hardware-accelerated version of computeSecretHash (600k rounds).
 * @deprecated VaultSessionManager verifies secrets via XChaCha20-Poly1305 AEAD tag and stores no verifier hash.
 */
export const computeSecretHashAsync = async (secret: string, salt: Uint8Array): Promise<string> => {
  const bytes = new TextEncoder().encode(secret);
  const derived = await pbkdf2Async(bytes, salt, VAULT_SECRET_HASH_PBKDF2_ITERATIONS, 32);
  return uint8ArrayToHex(derived);
};

/**
 * Wraps (encrypts) the Vault Master Key using a Key Encryption Key (KEK).
 */
export const wrapVaultKey = (
  vaultMasterKey: Uint8Array,
  kek: Uint8Array,
): { ciphertext: string; nonce: string } => {
  const nonce = new Uint8Array(NONCE_BYTE_LENGTH);
  crypto.getRandomValues(nonce);

  const cipher = xchacha20poly1305(kek, nonce);
  const ciphertextBytes = cipher.encrypt(vaultMasterKey);

  return {
    ciphertext: uint8ArrayToBase64(ciphertextBytes),
    nonce: uint8ArrayToBase64(nonce),
  };
};

/**
 * Unwraps (decrypts) the Vault Master Key using a Key Encryption Key (KEK).
 */
export const unwrapVaultKey = (
  ciphertextB64: string,
  nonceB64: string,
  kek: Uint8Array,
): { data: Uint8Array | null; error: string | null } => {
  try {
    const ciphertext = base64ToUint8Array(ciphertextB64);
    const nonce = base64ToUint8Array(nonceB64);

    if (nonce.byteLength !== NONCE_BYTE_LENGTH) {
      return { data: null, error: 'Invalid nonce length' };
    }

    const cipher = xchacha20poly1305(kek, nonce);
    const decryptedBytes = cipher.decrypt(ciphertext);

    if (decryptedBytes.byteLength !== VAULT_KEY_BYTE_LENGTH) {
      return { data: null, error: 'Invalid decrypted key length' };
    }

    return { data: decryptedBytes, error: null };
  } catch (err) {
    return { data: null, error: (err as Error).message || 'Failed to unwrap vault key' };
  }
};
