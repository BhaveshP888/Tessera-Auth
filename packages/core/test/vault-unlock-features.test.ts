import { describe, expect, it } from 'bun:test';
import {
  BookmarkSchema,
  RecoveryKitSchema,
  VaultConfigSchema,
} from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  createPasskeyVaultEnvelope,
  createVaultRecoveryKit,
  decryptVaultRecoveryKit,
  derivePasskeyVaultKey,
  unwrapPasskeyVaultKey,
} from '../src/index.js';

const VAULT_KEY = new Uint8Array(32).fill(42);
const PRF_OUTPUT = new Uint8Array(32).fill(9);
const WRONG_PRF_OUTPUT = new Uint8Array(32).fill(8);
const RECOVERY_PASSPHRASE = 'correct horse battery staple 2026';

function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

describe('Recovery Kit encryption', () => {
  it('round-trips the vault key with a strong passphrase and never stores plaintext secrets', () => {
    const created = createVaultRecoveryKit(VAULT_KEY, RECOVERY_PASSPHRASE, new Date('2026-12-15T00:00:00.000Z'));
    expect(created.success).toBe(true);
    if (!created.success) return;

    const kit = RecoveryKitSchema.parse(created.kit);
    const serialized = JSON.stringify(kit);
    expect(serialized).not.toContain(base64Of(VAULT_KEY));
    expect(serialized).not.toContain('4242424242424242');
    expect(serialized).not.toContain(RECOVERY_PASSPHRASE);
    expect(kit.kdf.algorithm).toBe('PBKDF2-SHA256');
    expect(kit.kdf.iterations).toBe(200_000);

    const decrypted = decryptVaultRecoveryKit(serialized, RECOVERY_PASSPHRASE);
    expect(decrypted.success).toBe(true);
    if (!decrypted.success) return;
    expect(Array.from(decrypted.vaultMasterKey)).toEqual(Array.from(VAULT_KEY));
    decrypted.vaultMasterKey.fill(0);

    const wrong = decryptVaultRecoveryKit(serialized, 'another-strong-passphrase-2026');
    expect(wrong.success).toBe(false);

    expect(decryptVaultRecoveryKit(serialized, 'short').success).toBe(false);
    expect(decryptVaultRecoveryKit('{not-json', RECOVERY_PASSPHRASE).success).toBe(false);
    expect(decryptVaultRecoveryKit({ format: 'other' }, RECOVERY_PASSPHRASE).success).toBe(false);
  });

  it('validates the vault key and passphrase when creating a kit', () => {
    expect(createVaultRecoveryKit(new Uint8Array(16), RECOVERY_PASSPHRASE).success).toBe(false);
    expect(createVaultRecoveryKit(VAULT_KEY, '1234567890123').success).toBe(false);
    expect(createVaultRecoveryKit(VAULT_KEY, 'short').success).toBe(false);
  });

  it('exports only while unlocked and restores with a new PIN without losing sealed items', async () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'recovery-device' });
    expect(engine.exportRecoveryKit(RECOVERY_PASSPHRASE).success).toBe(false);
    expect(engine.restoreVaultFromRecoveryKit('{}', RECOVERY_PASSPHRASE, '7654321').success).toBe(false);

    expect(engine.setupVault('1234567', 7, 15).success).toBe(true);
    engine.addBookmark({
      url: 'https://vault.secret.example/item',
      title: 'Recoverable Secret',
      notes: 'sealed note',
      isVault: true,
    });
    const exported = engine.exportRecoveryKit('too-short');
    expect(exported.success).toBe(false);

    const kitResult = engine.exportRecoveryKit(RECOVERY_PASSPHRASE);
    expect(kitResult.success).toBe(true);
    expect(kitResult.kit).toBeDefined();
    const kitText = kitResult.kit!;
    expect(kitText).not.toContain('Recoverable Secret');
    expect(kitText).not.toContain('vault.secret.example');
    expect(kitText).not.toContain('sealed note');
    expect(kitText).not.toContain(base64Of(new Uint8Array(engine.vaultSession.getVaultMasterKey()!)));

    engine.lockVault();
    expect(engine.exportRecoveryKit(RECOVERY_PASSPHRASE).success).toBe(false);

    // Wrong passphrase fails without wiping.
    const wrongRestore = engine.restoreVaultFromRecoveryKit(kitText, 'wrong-strong-passphrase-2026', '7654321');
    expect(wrongRestore.success).toBe(false);
    expect(engine.getVaultConfig().isConfigured).toBe(true);

    // Weak new PIN fails; existing vault remains configured.
    const weakPin = engine.restoreVaultFromRecoveryKit(kitText, RECOVERY_PASSPHRASE, '123');
    expect(weakPin.success).toBe(false);

    const restored = engine.restoreVaultFromRecoveryKit(
      kitText,
      RECOVERY_PASSPHRASE,
      '7654321',
      7,
      15,
    );
    expect(restored.success).toBe(true);
    expect(engine.isVaultUnlocked()).toBe(true);
    expect(engine.getVaultConfig().failedAttempts).toBe(0);
    expect(engine.getVaultConfig().wipeAfterAttempts).toBe(7);
    expect(engine.getVaultConfig().autoLockTimeoutMinutes).toBe(15);
    const bookmark = engine.getBookmarks().find((item) => item.isVault);
    expect(bookmark?.title).toBe('Recoverable Secret');
    expect(bookmark?.url).toBe('https://vault.secret.example/item');

    // Old PIN no longer works; new PIN does.
    engine.lockVault();
    const oldPinUnlock = engine.unlockVault('1234567');
    expect(oldPinUnlock.success).toBe(false);
    const newPinUnlock = engine.unlockVault('7654321');
    expect(newPinUnlock.success).toBe(true);
    expect(engine.getBookmarks().find((item) => item.isVault)?.title).toBe('Recoverable Secret');

    // Reload persistence check.
    const reloaded = new LocalStoreEngine({ storage, deviceId: 'recovery-device-2' });
    expect(reloaded.unlockVault('7654321').success).toBe(true);
    expect(reloaded.getBookmarks().find((item) => item.isVault)?.title).toBe('Recoverable Secret');
    const rawStorage = JSON.stringify(storage);
    expect(rawStorage).not.toContain('Recoverable Secret');
    expect(rawStorage).not.toContain('sealed note');
  }, 15_000);
});

describe('Passkey unlock envelopes', () => {
  it('wraps and unwraps the vault key only with the matching PRF output', () => {
    const first = createPasskeyVaultEnvelope({
      vaultMasterKey: VAULT_KEY,
      prfOutput: PRF_OUTPUT,
      credentialId: 'cred-1',
      rpId: 'example.com',
      label: 'Laptop passkey',
      now: new Date('2026-12-15T00:00:00.000Z'),
    });
    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(JSON.stringify(first.config)).not.toContain(base64Of(VAULT_KEY));
    expect(first.config.credentialId).toBe('cred-1');
    expect(first.config.label).toBe('Laptop passkey');

    const unwrapped = unwrapPasskeyVaultKey(first.config, PRF_OUTPUT);
    expect(unwrapped.success).toBe(true);
    if (!unwrapped.success) return;
    expect(Array.from(unwrapped.vaultMasterKey)).toEqual(Array.from(VAULT_KEY));
    unwrapped.vaultMasterKey.fill(0);

    expect(unwrapPasskeyVaultKey(first.config, WRONG_PRF_OUTPUT).success).toBe(false);
    expect(unwrapPasskeyVaultKey(first.config, new Uint8Array(3)).success).toBe(false);

    // A fresh salt produces a distinct envelope for the same inputs.
    const second = createPasskeyVaultEnvelope({
      vaultMasterKey: VAULT_KEY,
      prfOutput: PRF_OUTPUT,
      credentialId: 'cred-1',
    });
    expect(second.success).toBe(true);
    if (second.success) {
      expect(second.config.salt).not.toBe(first.config.salt);
    }

    expect(() => derivePasskeyVaultKey(new Uint8Array(16), new Uint8Array(16))).toThrow();
  });

  it('enables passkey unlock while unlocked, rejects wrong PRF, and unlocks vault items', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'passkey-device' });
    const unconfiguredEnvelope = createPasskeyVaultEnvelope({
      vaultMasterKey: VAULT_KEY,
      prfOutput: PRF_OUTPUT,
      credentialId: 'cred',
    });
    expect(unconfiguredEnvelope.success).toBe(true);
    if (unconfiguredEnvelope.success) {
      expect(engine.enablePasskeyUnlock(unconfiguredEnvelope.config).success).toBe(false);
    }

    expect(engine.setupVault('1234567', 3, 10).success).toBe(true);
    engine.addBookmark({
      url: 'https://passkey.secret.example/item',
      title: 'Passkey Secret',
      isVault: true,
    });
    const vaultKey = new Uint8Array(engine.vaultSession.getVaultMasterKey()!);
    const envelope = createPasskeyVaultEnvelope({
      vaultMasterKey: vaultKey,
      prfOutput: PRF_OUTPUT,
      credentialId: 'cred-1',
      label: 'Platform passkey',
    });
    expect(envelope.success).toBe(true);
    if (!envelope.success) return;
    expect(engine.enablePasskeyUnlock(envelope.config).success).toBe(true);
    expect(engine.getVaultConfig().passkeyUnlock?.credentialId).toBe('cred-1');

    const rawConfig = storage.getItem('tessera_v1_vaultConfig') ?? '';
    expect(rawConfig).not.toContain(base64Of(vaultKey));
    expect(JSON.stringify(storage)).not.toContain('Passkey Secret');

    engine.lockVault();
    const wrong = engine.unlockVaultWithPasskey(WRONG_PRF_OUTPUT);
    expect(wrong.success).toBe(false);
    if (!wrong.success) {
      expect(wrong.wiped).toBe(false);
    }
    expect(engine.isVaultUnlocked()).toBe(false);
    expect(engine.getVaultConfig().failedAttempts).toBe(0);

    // Failed passkey attempts never trigger PIN wipe.
    const failingAttempts = engine.getVaultConfig().wipeAfterAttempts;
    expect(failingAttempts).toBe(3);
    expect(engine.getVaultConfig().isConfigured).toBe(true);

    const unlocked = engine.unlockVaultWithPasskey(PRF_OUTPUT);
    expect(unlocked.success).toBe(true);
    expect(engine.isVaultUnlocked()).toBe(true);
    expect(engine.getBookmarks().find((item) => item.isVault)?.title).toBe('Passkey Secret');

    // Persisted config survives reload.
    const reloaded = new LocalStoreEngine({ storage, deviceId: 'passkey-device-2' });
    expect(reloaded.getVaultConfig().passkeyUnlock?.credentialId).toBe('cred-1');
    const reloadUnlock = reloaded.unlockVaultWithPasskey(PRF_OUTPUT);
    expect(reloadUnlock.success).toBe(true);
    expect(reloaded.getBookmarks().find((item) => item.isVault)?.title).toBe('Passkey Secret');

    reloaded.disablePasskeyUnlock();
    reloaded.lockVault();
    expect(reloaded.getVaultConfig().passkeyUnlock).toBeUndefined();
    expect(reloaded.unlockVaultWithPasskey(PRF_OUTPUT).success).toBe(false);
    // PIN still works after disabling passkey unlock.
    expect(reloaded.unlockVault('1234567').success).toBe(true);
  });

  it('keeps schemas backward compatible for legacy bookmark and vault config records', () => {
    const legacyBookmark = {
      id: 'legacy',
      url: 'https://example.com',
      title: 'Legacy',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const parsed = BookmarkSchema.parse(legacyBookmark);
    expect(parsed.readerContent).toBeUndefined();
    expect(parsed.highlights).toBeUndefined();

    const legacyVault = VaultConfigSchema.parse({});
    expect(legacyVault.isConfigured).toBe(false);
    expect(legacyVault.passkeyUnlock).toBeUndefined();
  });
});
