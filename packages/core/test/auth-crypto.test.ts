import { describe, expect, it } from 'bun:test';
import {
  deriveAuthAndEncryptionKeys,
  deriveAuthAndEncryptionKeysWithSalt,
  buildAuthKdfSaltString,
  generateOpaqueKdfSalt,
  generateAccountRecoveryKey,
  normalizeAccountRecoveryKey,
  wrapMasterKeyWithRecoveryKey,
  unwrapMasterKeyWithRecoveryKey,
  serializeAccountEmergencyKit,
  wrapMasterKey,
  unwrapMasterKey,
  generateMasterKey,
  generateTotpSecret,
  generateTotpCode,
  verifyTotpCode,
  generateTotpUri,
  generateBackupCodes,
} from '../src/index.js';

describe('Auth Cryptography & Zero-Knowledge Key Exchange', () => {
  it('deterministically derives authKey, encKey, and authKeyHash from email & password', () => {
    const email = 'user@example.com';
    const password = 'SuperSecretMasterPassword123!';

    // Using lower iterations for test execution speed
    const keys1 = deriveAuthAndEncryptionKeys(email, password, 5_000);
    const keys2 = deriveAuthAndEncryptionKeys('  USER@example.com  ', password, 5_000);

    expect(keys1.authKey).toEqual(keys2.authKey);
    expect(keys1.encKey).toEqual(keys2.encKey);
    expect(keys1.authKeyHash).toEqual(keys2.authKeyHash);
    expect(keys1.authKeyHash).toHaveLength(64);

    // Different password yields different keys
    const keysDiff = deriveAuthAndEncryptionKeys(email, 'DifferentPassword!', 5_000);
    expect(keysDiff.authKeyHash).not.toEqual(keys1.authKeyHash);
    expect(keysDiff.encKey).not.toEqual(keys1.encKey);
  });

  it('wraps and unwraps the master key accurately with encKey', () => {
    const masterKey = generateMasterKey();
    const { encKey } = deriveAuthAndEncryptionKeys('test@test.com', 'mypassword', 5_000);

    const envelope = wrapMasterKey(masterKey, encKey);
    expect(envelope.wrappedMasterKey).toBeDefined();
    expect(envelope.wrappedMasterKeyNonce).toBeDefined();

    // Unwrap on a second device with the same encKey
    const unwrapped = unwrapMasterKey(
      envelope.wrappedMasterKey,
      envelope.wrappedMasterKeyNonce,
      encKey,
    );

    expect(unwrapped.error).toBeNull();
    expect(unwrapped.masterKey).toEqual(masterKey);

    // Fail unwrap with wrong encKey
    const wrongKeys = deriveAuthAndEncryptionKeys('test@test.com', 'wrongpassword', 5_000);
    const failUnwrapped = unwrapMasterKey(
      envelope.wrappedMasterKey,
      envelope.wrappedMasterKeyNonce,
      wrongKeys.encKey,
    );
    expect(failUnwrapped.masterKey).toBeNull();
    expect(failUnwrapped.error).toBeDefined();
  });

  it('generates and verifies RFC 6238 TOTP codes accurately', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]+$/);

    const now = Date.now();
    const code = generateTotpCode(secret, now);
    expect(code).toHaveLength(6);
    expect(/^\d{6}$/.test(code)).toBe(true);

    // Verify current code
    expect(verifyTotpCode(secret, code, now)).toBe(true);

    // Verify code within ±30s window
    expect(verifyTotpCode(secret, code, now + 25_000)).toBe(true);
    expect(verifyTotpCode(secret, code, now - 25_000)).toBe(true);

    // Reject invalid / expired code (> 60s skew)
    expect(verifyTotpCode(secret, code, now + 90_000)).toBe(false);
    expect(verifyTotpCode(secret, '999999', now)).toBe(false);

    // Generate URI
    const uri = generateTotpUri(secret, 'alice@example.com');
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain(secret);
    expect(uri).toContain('alice%40example.com');

    // Generate backup codes
    const backupCodes = generateBackupCodes(10);
    expect(backupCodes).toHaveLength(10);
    expect(backupCodes[0]).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}$/);
  });

  it('derives v2 keys from opaque random salt independent of email/username', () => {
    const masterKey = generateMasterKey();
    const v1Keys = deriveAuthAndEncryptionKeys('alice@example.com', 'MyPassword123!', 5_000);
    const v1Envelope = wrapMasterKey(masterKey, v1Keys.encKey);

    // Upgrade to opaque v2 salt (as performed when setting a username or changing email).
    const salt = generateOpaqueKdfSalt();
    expect(salt).toHaveLength(64);
    const saltString = buildAuthKdfSaltString(salt, 2);
    expect(saltString.startsWith('tessera_auth_salt_v2:')).toBe(true);

    const v2Keys = deriveAuthAndEncryptionKeysWithSalt(saltString, 'MyPassword123!', 5_000);
    const unwrappedV1 = unwrapMasterKey(
      v1Envelope.wrappedMasterKey,
      v1Envelope.wrappedMasterKeyNonce,
      v1Keys.encKey,
    );
    expect(unwrappedV1.masterKey).toEqual(masterKey);

    const v2Envelope = wrapMasterKey(unwrappedV1.masterKey!, v2Keys.encKey);
    const unwrappedV2 = unwrapMasterKey(
      v2Envelope.wrappedMasterKey,
      v2Envelope.wrappedMasterKeyNonce,
      v2Keys.encKey,
    );
    expect(unwrappedV2.masterKey).toEqual(masterKey);
    expect(v2Keys.authKeyHash).not.toEqual(v1Keys.authKeyHash);
  });

  it('generates, normalizes, wraps, and unwraps Master Key using Account Recovery Key', () => {
    const masterKey = generateMasterKey();
    const recoveryKey = generateAccountRecoveryKey();
    expect(recoveryKey).toMatch(/^TESSERA-([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/);

    // Normalization ignores prefix, dashes, spaces, and case.
    const messyInput = `  ${recoveryKey.toLowerCase().replace(/-/g, ' ')}  `;
    expect(normalizeAccountRecoveryKey(messyInput)).toBe(
      normalizeAccountRecoveryKey(recoveryKey),
    );
    expect(normalizeAccountRecoveryKey('too-short')).toBeNull();
    expect(normalizeAccountRecoveryKey('TESSERA-0000-1111-8888-9999-AAAA-BBBB-CCCC-DDDD')).toBeNull();

    const envelope = wrapMasterKeyWithRecoveryKey(masterKey, recoveryKey);
    expect(envelope.recoveryKeyHash).toHaveLength(64);

    // Unwrap works with messy formatted user input.
    const restored = unwrapMasterKeyWithRecoveryKey(
      envelope.recoveryWrappedMasterKey,
      envelope.recoveryWrappedMasterKeyNonce,
      messyInput,
    );
    expect(restored.error).toBeNull();
    expect(restored.masterKey).toEqual(masterKey);

    // Wrong recovery key fails cleanly.
    const otherKey = generateAccountRecoveryKey();
    const failed = unwrapMasterKeyWithRecoveryKey(
      envelope.recoveryWrappedMasterKey,
      envelope.recoveryWrappedMasterKeyNonce,
      otherKey,
    );
    expect(failed.masterKey).toBeNull();
    expect(failed.error).toBeTruthy();

    // Emergency kit text contains required details and never leaks plaintext master key.
    const kit = serializeAccountEmergencyKit({
      email: 'alice@example.com',
      username: 'alice',
      recoveryKey,
    });
    expect(kit).toContain(recoveryKey);
    expect(kit).toContain('@alice');
    expect(kit).toContain('alice@example.com');
  });
});
