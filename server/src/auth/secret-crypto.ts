import crypto from 'node:crypto';

const MIN_SECRET_LENGTH = 32;

let devFallbackKey: Buffer | null = null;

/**
 * Returns a 256-bit encryption key derived from environment secrets.
 * Production requires an explicit high-entropy secret; there is no hardcoded default.
 */
const getEncryptionKey = (): Buffer => {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const secret = isProduction
    ? process.env['TOTP_ENCRYPTION_KEY'] || process.env['AUTH_SECRET']
    : process.env['TOTP_ENCRYPTION_KEY'] ||
      process.env['AUTH_SECRET'] ||
      process.env['JWT_SECRET'];

  if (secret) {
    if (isProduction && secret.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `CRITICAL SECURITY CONFIGURATION ERROR: TOTP_ENCRYPTION_KEY must be at least ${MIN_SECRET_LENGTH} characters in production.`,
      );
    }
    return crypto.createHash('sha256').update(secret).digest();
  }

  if (isProduction) {
    throw new Error(
      'CRITICAL SECURITY CONFIGURATION ERROR: TOTP_ENCRYPTION_KEY must be defined in production.',
    );
  }

  if (!devFallbackKey) {
    console.warn(
      '[Tessera Auth] No TOTP_ENCRYPTION_KEY/AUTH_SECRET/JWT_SECRET set. Using an ephemeral development encryption key.',
    );
    devFallbackKey = crypto.randomBytes(32);
  }
  return devFallbackKey;
};

/**
 * Encrypts a sensitive secret (such as a TOTP key) using AES-256-GCM before database storage.
 */
export const encryptDatabaseSecret = (plaintext: string): string => {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
};

/**
 * Decrypts a database secret stored with AES-256-GCM.
 * Rejects malformed or unauthenticated values (no silent plaintext fallback).
 */
export const decryptDatabaseSecret = (storedValue: string): string => {
  if (!storedValue) return '';
  const parts = storedValue.split(':');
  if (parts.length !== 3) {
    throw new Error('Stored secret is malformed or uses an unsupported legacy format.');
  }

  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('Stored secret is malformed.');
  }
  if (!/^[0-9a-f]+$/i.test(ivHex) || !/^[0-9a-f]+$/i.test(tagHex) || !/^[0-9a-f]*$/i.test(dataHex)) {
    throw new Error('Stored secret contains invalid encoding.');
  }

  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Stored secret has invalid encryption parameters.');
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return decipher.update(data).toString('utf8') + decipher.final('utf8');
};
