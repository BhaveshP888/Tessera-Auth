import crypto from 'node:crypto';
import { argon2id } from '@tessera/core';

export interface AuthHashResult {
  hashHex: string;
  saltHex: string;
}

let cachedPepper: string | null = null;

function getAuthPepper(): string {
  if (cachedPepper) return cachedPepper;

  const envPepper =
    process.env['AUTH_PEPPER'] ||
    process.env['SERVER_AUTH_PEPPER'] ||
    process.env['JWT_SECRET'] ||
    process.env['AUTH_SECRET'];

  if (envPepper) {
    cachedPepper = envPepper;
    return cachedPepper;
  }

  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'CRITICAL SECURITY CONFIGURATION ERROR: AUTH_PEPPER (or JWT_SECRET/AUTH_SECRET) must be defined in production.',
    );
  }

  cachedPepper = 'dev-only-tessera-auth-pepper';
  return cachedPepper;
}

/**
 * Computes a constant-memory HMAC-SHA256 verifier over the client's 256-bit
 * PBKDF2-derived `authKeyHash`. Avoids blocking the Node/Bun event loop or
 * allocating 19 MB per login on 512 MB containers.
 */
export const hashAuthKey = (authKeyHash: string): AuthHashResult => {
  const normalized = authKeyHash.trim().toLowerCase();
  const digest = crypto
    .createHmac('sha256', getAuthPepper())
    .update(normalized)
    .digest('hex');

  return {
    hashHex: digest,
    saltHex: '',
  };
};

/**
 * Verifies a client's `authKeyHash` in constant time. Supports both HMAC-SHA256
 * (saltHex === '') and legacy salted Argon2id rows for backward compatibility.
 */
export const verifyAuthKey = (
  authKeyHash: string,
  storedHashHex: string,
  saltHex: string,
): boolean => {
  try {
    const normalized = authKeyHash.trim().toLowerCase();
    const expectedBuf = Buffer.from(storedHashHex, 'hex');

    let actualBuf: Buffer;
    if (!saltHex) {
      actualBuf = crypto
        .createHmac('sha256', getAuthPepper())
        .update(normalized)
        .digest();
    } else {
      const computedBytes = argon2id(authKeyHash, saltHex, {
        t: 2,
        m: 19456,
        p: 1,
        dkLen: 32,
      });
      actualBuf = Buffer.from(computedBytes);
    }

    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
};

/**
 * Compares two hex strings in constant time so attackers cannot guess a secret
 * byte-by-byte by measuring how fast the comparison fails.
 */
export const timingSafeHexEqual = (firstHex: string, secondHex: string): boolean => {
  try {
    const firstBuffer = Buffer.from(firstHex, 'hex');
    const secondBuffer = Buffer.from(secondHex, 'hex');
    if (firstBuffer.length === 0 || firstBuffer.length !== secondBuffer.length) {
      return false;
    }
    return crypto.timingSafeEqual(firstBuffer, secondBuffer);
  } catch {
    return false;
  }
};

/**
 * Hashes a 6-digit email verification code using the server secret pepper so
 * a leaked database or cache snapshot cannot reveal active verification codes.
 */
export const hashOtpCode = (otpCode: string): string => {
  return crypto
    .createHmac('sha256', getAuthPepper())
    .update(otpCode.trim())
    .digest('hex');
};
