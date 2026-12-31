import { describe, expect, it } from 'bun:test';
import { VaultSessionManager } from '../src/crypto/vault-session.js';
import {
  derivePinKey,
  generateVaultMasterKey,
  generateVaultSalt,
  wrapVaultKey,
} from '../src/crypto/vault.js';
import { generateMasterKey, uint8ArrayToHex } from '../src/crypto/keys.js';
import { LocalStoreEngine, MemoryStorageAdapter } from '../src/store/engine.js';
import type { Bookmark, VaultConfig } from '@tessera/schemas';

describe('VaultSessionManager Deep Module', () => {
  const session = new VaultSessionManager();

  const sampleBookmark: Bookmark = {
    id: 'b-vault-test-1',
    url: 'https://secret.local/infra',
    title: 'Secret Infrastructure Config',
    description: 'Internal nodes and encryption keys',
    notes: 'Restricted access only',
    faviconUrl: '',
    previewImageUrl: '',
    tags: ['vault', 'infra'],
    collectionId: null,
    isVault: true,
    isArchived: false,
    isFavorite: true,
    isPinned: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deletedAt: null,
  };

  it('manages setup, unlock, sealing, and auto-lock memory safety', () => {
    expect(session.isUnlocked()).toBe(false);

    // Setup vault with 7-digit PIN
    const config = session.setup('1234567');
    expect(config.isConfigured).toBe(true);
    expect(session.isUnlocked()).toBe(true);

    // Seal bookmark with active session
    const sealed = session.seal(sampleBookmark);
    expect(sealed.ciphertext).toBeDefined();
    expect(sealed.nonce).toBeDefined();

    // Unseal record
    const unsealed = session.unseal(sealed.ciphertext, sealed.nonce, sampleBookmark.id);
    expect(unsealed).toBeDefined();
    expect(unsealed?.title).toBe('Secret Infrastructure Config');

    // Lock session
    session.lock();
    expect(session.isUnlocked()).toBe(false);

    // Sealed operations fail while locked
    expect(() => session.seal(sampleBookmark)).toThrow('Vault is locked');
    expect(session.unseal(sealed.ciphertext, sealed.nonce, sampleBookmark.id)).toBeNull();

    // Unlock with invalid PIN fails
    const badUnlock = session.unlock('9999999', config);
    expect(badUnlock).toBe(false);
    expect(session.isUnlocked()).toBe(false);

    // Unlock with correct PIN succeeds
    const goodUnlock = session.unlock('1234567', config);
    expect(goodUnlock).toBe(true);
    expect(session.isUnlocked()).toBe(true);

    // Unseal works again
    const reUnsealed = session.unseal(sealed.ciphertext, sealed.nonce, sampleBookmark.id);
    expect(reUnsealed?.url).toBe('https://secret.local/infra');
  });

  it('handles cross-device sync restoration deterministically', () => {
    const device1MasterKey = generateMasterKey();
    const syncPassphrase = 'my-ultra-strong-vault-passphrase-2026';

    const device1Session = new VaultSessionManager();
    const config1 = device1Session.setup('1111111', syncPassphrase, device1MasterKey);
    expect(config1.isSyncEnabled).toBe(true);

    // Device 1 seals a vault bookmark
    const sealed = device1Session.seal(sampleBookmark);

    // Device 2 restores from the same Master Key and Passphrase with its own local PIN
    const device2Session = new VaultSessionManager();
    const config2 = device2Session.restoreFromSync(syncPassphrase, device1MasterKey, '7777777');
    expect(config2.isSyncEnabled).toBe(true);
    expect(device2Session.isUnlocked()).toBe(true);

    // Device 2 unseals Device 1's record perfectly!
    const unsealedOnDevice2 = device2Session.unseal(sealed.ciphertext, sealed.nonce, sampleBookmark.id);
    expect(unsealedOnDevice2?.title).toBe('Secret Infrastructure Config');
  });

  it('enables cross-device sync on an existing vault using passphrase and user PIN', () => {
    const session = new VaultSessionManager();
    const config = session.setup('1234567');
    const masterKey = generateMasterKey();
    const passphrase = 'my-ultra-strong-vault-passphrase-2026';

    const syncedConfig = session.enableSync(passphrase, masterKey, '1234567', config);
    expect(syncedConfig.isSyncEnabled).toBe(true);

    // Lock and verify unlocking with original user PIN succeeds
    session.lock();
    const unlocked = session.unlock('1234567', syncedConfig);
    expect(unlocked).toBe(true);

    // Verify unlocking with dummy PIN '0000000' fails
    session.lock();
    const dummyUnlocked = session.unlock('0000000', syncedConfig);
    expect(dummyUnlocked).toBe(false);
  });

  it('restores an active vault session from a 32-byte key and rejects invalid key lengths', () => {
    const sourceSession = new VaultSessionManager();
    sourceSession.setup('1234567');
    const sealed = sourceSession.seal(sampleBookmark);
    const exportedKey = new Uint8Array(sourceSession.getVaultMasterKey()!);

    const targetSession = new VaultSessionManager();
    expect(targetSession.isUnlocked()).toBe(false);

    expect(() => targetSession.restoreSessionKey(new Uint8Array(16))).toThrow(
      'Vault key must be exactly 32 bytes',
    );
    expect(() => targetSession.restoreSessionKey(new Uint8Array(64))).toThrow(
      'Vault key must be exactly 32 bytes',
    );
    expect(targetSession.isUnlocked()).toBe(false);

    targetSession.restoreSessionKey(exportedKey);
    expect(targetSession.isUnlocked()).toBe(true);

    // Mutating caller buffer must not affect the stored session key
    exportedKey.fill(0);

    const unsealed = targetSession.unseal(sealed.ciphertext, sealed.nonce, sampleBookmark.id);
    expect(unsealed).not.toBeNull();
    expect(unsealed?.title).toBe('Secret Infrastructure Config');
    expect(unsealed?.url).toBe('https://secret.local/infra');
  });

  it('restores LocalStoreEngine vault session in memory without persisting plaintext to storage', () => {
    const storage = new MemoryStorageAdapter();
    const originalUrl = 'https://vault.internal/credentials';

    const engine1 = new LocalStoreEngine({ storage, deviceId: 'vault-restore-source' });
    const setupRes = engine1.setupVault('1234567');
    expect(setupRes.success).toBe(true);

    const keyBytes = new Uint8Array(engine1.vaultSession.getVaultMasterKey()!);
    engine1.addBookmark({
      url: originalUrl,
      title: 'Internal Vault Credentials',
      notes: 'Do not persist plaintext to storage',
      isVault: true,
    });
    engine1.lockVault();

    // Simulate a fresh runtime reading sealed bookmarks from shared storage
    const engine2 = new LocalStoreEngine({ storage, deviceId: 'vault-restore-target' });
    expect(engine2.isVaultUnlocked()).toBe(false);
    expect(engine2.getBookmarks()[0]?.title).toBe('Locked Vault Item');
    expect(engine2.getBookmarks()[0]?.url).toBe('');

    // Reject invalid key lengths
    expect(engine2.restoreVaultSessionKey(new Uint8Array(16))).toBe(false);
    expect(engine2.restoreVaultSessionKey(new Uint8Array(64))).toBe(false);
    expect(engine2.isVaultUnlocked()).toBe(false);

    // Unconfigured engine returns false even with a 32-byte key
    const unconfiguredEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'vault-unconfigured',
    });
    expect(unconfiguredEngine.restoreVaultSessionKey(keyBytes)).toBe(false);

    // Restore valid 32-byte key
    let notified = 0;
    engine2.subscribe(() => {
      notified++;
    });
    expect(engine2.restoreVaultSessionKey(keyBytes)).toBe(true);
    expect(engine2.isVaultUnlocked()).toBe(true);
    expect(notified).toBeGreaterThan(0);

    const restoredBookmark = engine2.getBookmarks()[0];
    expect(restoredBookmark).toBeDefined();
    expect(restoredBookmark?.title).not.toBe('Locked Vault Item');
    expect(restoredBookmark?.title).toBe('Internal Vault Credentials');
    expect(restoredBookmark?.url).toBe(originalUrl);

    // Storage must still hold only ciphertext and never plaintext or vaultMasterKey
    const rawBookmarks = storage.getItem('tessera_v1_bookmarks') ?? '';
    expect(rawBookmarks.includes(originalUrl)).toBe(false);
    expect(rawBookmarks.includes('Internal Vault Credentials')).toBe(false);
    expect(rawBookmarks.includes('Do not persist plaintext to storage')).toBe(false);
    expect(storage.getItem('tessera_v1_vaultMasterKey')).toBeNull();
  });

  it('supports Strong Password mode with Argon2id v2 and random salt', async () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'vault-password-v2' });
    const password = 'amber-lantern-river-94!';

    const setupRes = engine.setupVault(password, 5, 15, { unlockMode: 'password' });
    expect(setupRes.success).toBe(true);
    const config = engine.getVaultConfig();
    expect(config.unlockMode).toBe('password');
    expect(config.kdfVersion).toBe(2);
    expect(config.kdfAlgorithm).toBe('argon2id');
    expect(config.kdfParams).toEqual({ t: 2, m: 19_456, p: 1 });
    expect(config.pinHash).toBe('');

    engine.addBookmark({
      url: 'https://private.example/secret-doc',
      title: 'Password-Protected Vault Item',
      isVault: true,
    });
    engine.lockVault();

    const wrongRes = await engine.unlockVaultAsync('wrong-password-1234');
    expect(wrongRes.success).toBe(false);
    expect(wrongRes.error).toBe('Incorrect Vault password.');

    const okRes = await engine.unlockVaultAsync(password);
    expect(okRes.success).toBe(true);
    expect(engine.getBookmarks()[0]?.title).toBe('Password-Protected Vault Item');
  });

  it('unlocks legacy v1 PBKDF2 PIN vaults and upgrades seamlessly to Argon2id v2 Strong Password without losing bookmarks', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'vault-legacy-upgrade' });

    // Build an authentic legacy v1 PBKDF2-SHA256 config (no unlockMode, no kdfVersion, no kdfAlgorithm)
    const legacyPin = '4829103';
    const legacySalt = generateVaultSalt();
    const legacyVaultKey = generateVaultMasterKey();
    const legacyKek = derivePinKey(legacyPin, legacySalt);
    const wrapped = wrapVaultKey(legacyVaultKey, legacyKek);
    const legacyConfig: VaultConfig = {
      isConfigured: true,
      pinSalt: uint8ArrayToHex(legacySalt),
      pinHash: '',
      wipeAfterAttempts: 5,
      failedAttempts: 0,
      isSyncEnabled: false,
      encryptedVaultKeyWithPin: `${wrapped.ciphertext}:${wrapped.nonce}`,
      autoLockTimeoutMinutes: 5,
    };

    storage.setItem('tessera_v1_vaultConfig', JSON.stringify(legacyConfig));
    const migratedEngine = new LocalStoreEngine({ storage, deviceId: 'vault-legacy-upgrade' });

    const legacyUnlock = migratedEngine.unlockVault(legacyPin);
    expect(legacyUnlock.success).toBe(true);
    migratedEngine.addBookmark({
      url: 'https://legacy.example/keep-me',
      title: 'Legacy Vault Secret',
      isVault: true,
    });

    // Wrong current PIN fails cleanly without changing config
    const badChange = migratedEngine.changeVaultUnlockSecret('9999999', 'new-strong-passphrase-2026', {
      unlockMode: 'password',
    });
    expect(badChange.success).toBe(false);

    // Valid upgrade preserves sealed bookmark and rotates to Argon2id v2 with a fresh random salt
    const newPassword = 'new-strong-passphrase-2026';
    const okChange = migratedEngine.changeVaultUnlockSecret(legacyPin, newPassword, {
      unlockMode: 'password',
      wipeAfterAttempts: 3,
      autoLockMinutes: 15,
    });
    expect(okChange.success).toBe(true);
    const upgraded = migratedEngine.getVaultConfig();
    expect(upgraded.unlockMode).toBe('password');
    expect(upgraded.kdfVersion).toBe(2);
    expect(upgraded.kdfAlgorithm).toBe('argon2id');
    expect(upgraded.pinSalt).not.toBe(legacyConfig.pinSalt);
    expect(upgraded.wipeAfterAttempts).toBe(3);
    expect(upgraded.autoLockTimeoutMinutes).toBe(15);

    migratedEngine.lockVault();
    expect(migratedEngine.unlockVault(legacyPin).success).toBe(false);
    expect(migratedEngine.unlockVault(newPassword).success).toBe(true);
    expect(migratedEngine.getBookmarks()[0]?.title).toBe('Legacy Vault Secret');

    // Policy updates work without rotating keys
    const policyRes = migratedEngine.updateVaultPolicies({ wipeAfterAttempts: 10, autoLockMinutes: 30 });
    expect(policyRes.success).toBe(true);
    expect(migratedEngine.getVaultConfig().wipeAfterAttempts).toBe(10);
    expect(migratedEngine.getVaultConfig().autoLockTimeoutMinutes).toBe(30);
    expect(migratedEngine.getVaultConfig().pinSalt).toBe(upgraded.pinSalt);
  });
});
