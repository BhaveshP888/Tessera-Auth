import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_VAULT_ARGON2_PARAMS,
  VAULT_PASSPHRASE_PBKDF2_ITERATIONS,
  VAULT_PIN_PBKDF2_ITERATIONS,
  VAULT_SECRET_HASH_PBKDF2_ITERATIONS,
  computeSecretHash,
  deriveDeterministicSyncSalt,
  derivePassphraseKey,
  derivePinKey,
  deriveVaultKekArgon2id,
  deriveVaultMasterKeyFromPassphrase,
  deriveVaultMasterKeyFromPassphraseV2,
  evaluateVaultPasswordStrength,
  formatVaultKdfLabel,
  generateVaultMasterKey,
  generateVaultSalt,
  isValidPin,
  isValidSyncPassphrase,
  isValidVaultPassword,
  sanitizeVaultArgon2Params,
  unwrapVaultKey,
  wrapVaultKey,
} from '../src/crypto/vault.js';

describe('Vault Cryptography & Policy', () => {
  it('strictly validates 7-digit numeric PINs', () => {
    expect(isValidPin('1234567')).toBe(true);
    expect(isValidPin('0000000')).toBe(true);
    expect(isValidPin('9876543')).toBe(true);

    // Invalid PINs
    expect(isValidPin('1234')).toBe(false);       // 4 digits
    expect(isValidPin('123456')).toBe(false);     // 6 digits
    expect(isValidPin('12345678')).toBe(false);   // 8 digits
    expect(isValidPin('123456a')).toBe(false);   // non-numeric
    expect(isValidPin('       ')).toBe(false);   // spaces
  });

  it('strictly enforces minimum 12-char non-numeric passphrase for sync', () => {
    // Valid passphrases
    expect(isValidSyncPassphrase('correct-horse-battery-staple')).toBe(true);
    expect(isValidSyncPassphrase('MySecurePassphrase2026!')).toBe(true);
    expect(isValidSyncPassphrase('twelve chars!!')).toBe(true);

    // Invalid passphrases
    expect(isValidSyncPassphrase('short')).toBe(false);                  // < 12 chars
    expect(isValidSyncPassphrase('123456789012')).toBe(false);          // 12 digits, but purely numeric!
    expect(isValidSyncPassphrase('99999999999999999')).toBe(false);     // purely numeric
    expect(isValidSyncPassphrase('1234567')).toBe(false);               // 7-digit PIN cannot be used for sync!
  });

  it('wraps and unwraps Vault Master Key using 7-digit PIN key', () => {
    const salt = generateVaultSalt();
    const vaultMasterKey = generateVaultMasterKey();
    const pin = '4829103';

    // 1. Derive PIN KEK
    const pinKek = derivePinKey(pin, salt);
    expect(pinKek.byteLength).toBe(32);

    // 2. Wrap Vault Master Key
    const wrapped = wrapVaultKey(vaultMasterKey, pinKek);
    expect(wrapped.ciphertext).toBeString();
    expect(wrapped.nonce).toBeString();

    // 3. Unwrap with correct PIN KEK
    const unwrapRes = unwrapVaultKey(wrapped.ciphertext, wrapped.nonce, pinKek);
    expect(unwrapRes.error).toBeNull();
    expect(unwrapRes.data).toEqual(vaultMasterKey);

    // 4. Unwrap with wrong PIN KEK fails cleanly
    const wrongKek = derivePinKey('9999999', salt);
    const failRes = unwrapVaultKey(wrapped.ciphertext, wrapped.nonce, wrongKek);
    expect(failRes.data).toBeNull();
    expect(failRes.error).toBeDefined();
  });

  it('wraps and unwraps Vault Master Key using strong Sync Passphrase', () => {
    const salt = generateVaultSalt();
    const vaultMasterKey = generateVaultMasterKey();
    const passphrase = 'tessera-zero-knowledge-vault-2026';

    const passKek = derivePassphraseKey(passphrase, salt);
    expect(passKek.byteLength).toBe(32);

    const wrapped = wrapVaultKey(vaultMasterKey, passKek);

    const unwrapRes = unwrapVaultKey(wrapped.ciphertext, wrapped.nonce, passKek);
    expect(unwrapRes.error).toBeNull();
    expect(unwrapRes.data).toEqual(vaultMasterKey);
  });

  it('computes deterministic verification hashes for PIN checks', () => {
    const salt = generateVaultSalt();
    const hash1 = computeSecretHash('1234567', salt);
    const hash2 = computeSecretHash('1234567', salt);
    const hashDiff = computeSecretHash('7654321', salt);

    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hashDiff);
  });

  it('derives identical Vault Master Key on multiple paired devices using the same Passphrase', () => {
    const sharedMasterKey = new Uint8Array(32).fill(42);
    const passphrase = 'my-vault-sync-passphrase-2026';

    const keyDeviceA = deriveVaultMasterKeyFromPassphrase(passphrase, sharedMasterKey);
    const keyDeviceB = deriveVaultMasterKeyFromPassphrase(passphrase, sharedMasterKey);

    expect(keyDeviceA.byteLength).toBe(32);
    expect(keyDeviceA).toEqual(keyDeviceB);
  });

  it('derives domain-separated Argon2id v2 keys for password, pin, and sync modes', () => {
    const salt = generateVaultSalt();
    const masterKey = new Uint8Array(32).fill(77);
    const password = 'correct-horse-battery-staple-2026';

    const kekPassword = deriveVaultKekArgon2id(password, salt, 'password');
    const kekPin = deriveVaultKekArgon2id('4829103', salt, 'pin');
    const syncSaltA = deriveDeterministicSyncSalt(masterKey);
    const syncSaltB = deriveDeterministicSyncSalt(masterKey);
    const syncKeyA = deriveVaultMasterKeyFromPassphraseV2(password, masterKey);
    const syncKeyB = deriveVaultMasterKeyFromPassphraseV2(password, masterKey, syncSaltB);

    expect(kekPassword.byteLength).toBe(32);
    expect(kekPin.byteLength).toBe(32);
    expect(syncSaltA).toEqual(syncSaltB);
    expect(syncSaltA.byteLength).toBe(16);
    expect(syncSaltA).not.toEqual(masterKey.slice(0, 16));
    expect(syncKeyA).toEqual(syncKeyB);
    expect(syncKeyA).not.toEqual(deriveVaultMasterKeyFromPassphrase(password, masterKey));
    expect(isValidVaultPassword(password)).toBe(true);
    expect(isValidVaultPassword('12345678901234')).toBe(false);
    expect(VAULT_SECRET_HASH_PBKDF2_ITERATIONS).toBe(600_000);
    expect(VAULT_PIN_PBKDF2_ITERATIONS).toBe(120_000);
    expect(VAULT_PASSPHRASE_PBKDF2_ITERATIONS).toBe(210_000);
  });

  it('clamps tampered Argon2id params and formats accurate KDF labels', () => {
    expect(sanitizeVaultArgon2Params({ t: 99, m: 999_999_999, p: 100 })).toEqual({
      t: 8,
      m: 262_144,
      p: 4,
    });
    expect(sanitizeVaultArgon2Params({ t: 0, m: 1, p: 0 })).toEqual({
      t: 1,
      m: 8_192,
      p: 1,
    });
    expect(
      formatVaultKdfLabel({
        kdfVersion: 2,
        kdfAlgorithm: 'argon2id',
        kdfParams: DEFAULT_VAULT_ARGON2_PARAMS,
        unlockMode: 'password',
      }),
    ).toBe('Argon2id (19 MiB, t=2)');
    expect(formatVaultKdfLabel({ unlockMode: 'pin' })).toBe('PBKDF2-SHA256 (120k rounds)');
  });

  it('evaluates password strength without punishing long passphrases', () => {
    expect(evaluateVaultPasswordStrength('short').isAcceptable).toBe(false);
    expect(evaluateVaultPasswordStrength('12345678901234').isAcceptable).toBe(false);
    expect(evaluateVaultPasswordStrength('aaaaaaaaaaaa').label).toBe('Weak');

    const passphrase = evaluateVaultPasswordStrength('correct horse battery staple');
    expect(passphrase.isAcceptable).toBe(true);
    expect(passphrase.score).toBeGreaterThanOrEqual(3);

    const randomMix = evaluateVaultPasswordStrength('Tr0ub4dor&3!xK9#qW');
    expect(randomMix.isAcceptable).toBe(true);
    expect(randomMix.score).toBe(4);
  });
});
