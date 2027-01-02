import type { Bookmark, VaultConfig, VaultUnlockMode } from '@tessera/schemas';
import {
  DEFAULT_VAULT_ARGON2_PARAMS,
  deriveDeterministicSyncSalt,
  derivePinKey,
  derivePinKeyAsync,
  deriveVaultKekArgon2id,
  deriveVaultKekArgon2idAsync,
  deriveVaultMasterKeyFromPassphrase,
  deriveVaultMasterKeyFromPassphraseV2,
  generateVaultMasterKey,
  generateVaultSalt,
  getVaultUnlockMode,
  isValidPin,
  isValidVaultSecret,
  isVaultArgon2Config,
  unwrapVaultKey,
  wrapVaultKey,
} from './vault.js';
import { deriveRecordKey, uint8ArrayToHex, hexToUint8Array } from './keys.js';
import { sealRecord, unsealRecord } from './cipher.js';

export interface VaultSecretOptions {
  unlockMode?: VaultUnlockMode;
}

export interface VaultRestoreOptions extends VaultSecretOptions {
  kdfVersion?: 1 | 2;
}

export interface IVaultSessionManager {
  isUnlocked(): boolean;
  setup(secret: string, passphrase?: string, masterKey?: Uint8Array, options?: VaultSecretOptions): VaultConfig;
  unlock(secret: string, config: VaultConfig): boolean;
  restoreSessionKey(key: Uint8Array): void;
  lock(): void;
  seal(bookmark: Bookmark): { ciphertext: string; nonce: string };
  unseal(ciphertext: string, nonce: string, entityId: string): Bookmark | null;
  enableSync(passphrase: string, masterKey: Uint8Array, userSecret: string, config: VaultConfig): VaultConfig;
  restoreFromSync(passphrase: string, masterKey: Uint8Array, localSecret: string, options?: VaultRestoreOptions): VaultConfig;
  wipe(): void;
}

function resolveSetupUnlockMode(secret: string, options?: VaultSecretOptions): VaultUnlockMode {
  if (options?.unlockMode) {
    return options.unlockMode;
  }
  return isValidPin(secret) ? 'pin' : 'password';
}

function deriveKekForConfig(secret: string, salt: Uint8Array, config: VaultConfig): Uint8Array {
  if (isVaultArgon2Config(config)) {
    return deriveVaultKekArgon2id(secret, salt, getVaultUnlockMode(config), config.kdfParams);
  }
  return derivePinKey(secret, salt);
}

async function deriveKekForConfigAsync(secret: string, salt: Uint8Array, config: VaultConfig): Promise<Uint8Array> {
  if (isVaultArgon2Config(config)) {
    return deriveVaultKekArgon2idAsync(secret, salt, getVaultUnlockMode(config), config.kdfParams);
  }
  return derivePinKeyAsync(secret, salt);
}

/**
 * VaultSessionManager encapsulates the cryptographic lifecycle, memory safety,
 * and key unsealing of the Private Vault behind a deep, cohesive module interface.
 */
export class VaultSessionManager implements IVaultSessionManager {
  private activeVaultMasterKey: Uint8Array | null = null;
  private keyEpoch = 0;

  public isUnlocked(): boolean {
    return this.activeVaultMasterKey !== null;
  }

  public getVaultMasterKey(): Uint8Array | null {
    return this.activeVaultMasterKey;
  }

  public getKeyEpoch(): number {
    return this.keyEpoch;
  }

  private setActiveKey(nextKey: Uint8Array): void {
    if (this.activeVaultMasterKey) {
      this.activeVaultMasterKey.fill(0);
    }
    this.activeVaultMasterKey = nextKey;
    this.keyEpoch += 1;
  }

  /**
   * Restores an active vault session directly from a 32-byte Vault Master Key.
   */
  public restoreSessionKey(key: Uint8Array): void {
    if (key.byteLength !== 32) {
      throw new Error('Vault key must be exactly 32 bytes');
    }
    this.setActiveKey(new Uint8Array(key));
  }

  /**
   * Asynchronous unlock supporting Argon2id v2 vaults (password or PIN)
   * and backward-compatible legacy PBKDF2-SHA256 v1 vaults.
   */
  public async unlockAsync(secret: string, config: VaultConfig): Promise<boolean> {
    if (!config.isConfigured || !config.pinSalt || !config.encryptedVaultKeyWithPin) {
      return false;
    }

    const mode = getVaultUnlockMode(config);
    if (!isValidVaultSecret(secret, mode)) {
      return false;
    }

    let salt: Uint8Array;
    try {
      salt = hexToUint8Array(config.pinSalt);
    } catch {
      return false;
    }
    const kek = await deriveKekForConfigAsync(secret, salt, config);
    try {
      const parts = (config.encryptedVaultKeyWithPin || '').split(':');
      if (parts.length !== 2) return false;

      const [ciphertextB64, nonceB64] = parts;
      const unwrapResult = unwrapVaultKey(
        ciphertextB64!,
        nonceB64!,
        kek,
      );

      if (!unwrapResult.data) {
        return false;
      }

      this.setActiveKey(unwrapResult.data);
      return true;
    } finally {
      kek.fill(0);
    }
  }

  /**
   * Initializes a brand-new Private Vault using Argon2id (19 MiB, t=2, p=1)
   * with a fresh random 16-byte salt. Supports strong passwords (recommended)
   * and optional 7-digit PINs, plus optional cross-device sync passphrase.
   */
  public setup(
    secret: string,
    passphrase?: string,
    masterKey?: Uint8Array,
    options?: VaultSecretOptions,
  ): VaultConfig {
    const unlockMode = resolveSetupUnlockMode(secret, options);
    const pinSalt = generateVaultSalt();
    const kek = deriveVaultKekArgon2id(secret, pinSalt, unlockMode, DEFAULT_VAULT_ARGON2_PARAMS);
    try {
      let vaultMasterKey: Uint8Array;
      let isSyncEnabled = false;
      let syncPassphraseSalt: string | undefined = undefined;

      if (passphrase && masterKey) {
        if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
          throw new Error('Master key must be exactly 32 bytes');
        }
        const syncSalt = deriveDeterministicSyncSalt(masterKey);
        vaultMasterKey = deriveVaultMasterKeyFromPassphraseV2(
          passphrase,
          masterKey,
          syncSalt,
          DEFAULT_VAULT_ARGON2_PARAMS,
        );
        isSyncEnabled = true;
        syncPassphraseSalt = uint8ArrayToHex(syncSalt);
      } else {
        vaultMasterKey = generateVaultMasterKey();
      }

      const wrappedKey = wrapVaultKey(vaultMasterKey, kek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));
      vaultMasterKey.fill(0);

      return {
        isConfigured: true,
        unlockMode,
        kdfVersion: 2,
        kdfAlgorithm: 'argon2id',
        kdfParams: { ...DEFAULT_VAULT_ARGON2_PARAMS },
        pinSalt: uint8ArrayToHex(pinSalt),
        pinHash: '',
        wipeAfterAttempts: 5,
        failedAttempts: 0,
        isSyncEnabled,
        syncPassphraseSalt,
        encryptedVaultKeyWithPin: `${wrappedKey.ciphertext}:${wrappedKey.nonce}`,
        autoLockTimeoutMinutes: 5,
      };
    } finally {
      kek.fill(0);
    }
  }

  /**
   * Unlocks the vault using the configured secret (strong password or 7-digit PIN).
   * Cryptographically verifies validity via XChaCha20-Poly1305 MAC tag
   * to eliminate offline cracking hash oracles.
   */
  public unlock(secret: string, config: VaultConfig): boolean {
    if (!config.isConfigured || !config.pinSalt || !config.encryptedVaultKeyWithPin) {
      return false;
    }

    const mode = getVaultUnlockMode(config);
    if (!isValidVaultSecret(secret, mode)) {
      return false;
    }

    let salt: Uint8Array;
    try {
      salt = hexToUint8Array(config.pinSalt);
    } catch {
      return false;
    }
    const kek = deriveKekForConfig(secret, salt, config);
    try {
      const parts = (config.encryptedVaultKeyWithPin || '').split(':');
      if (parts.length !== 2) return false;

      const [ciphertextB64, nonceB64] = parts;
      const unwrapResult = unwrapVaultKey(
        ciphertextB64!,
        nonceB64!,
        kek,
      );

      if (!unwrapResult.data) {
        return false;
      }

      this.setActiveKey(unwrapResult.data);
      return true;
    } finally {
      kek.fill(0);
    }
  }

  /**
   * Immediately zeroes out the vault master key from memory and locks the vault.
   */
  public lock(): void {
    if (this.activeVaultMasterKey) {
      this.activeVaultMasterKey.fill(0);
      this.activeVaultMasterKey = null;
    }
    this.keyEpoch += 1;
  }

  /**
   * Seals a vault bookmark record with XChaCha20-Poly1305 using the active Vault Master Key.
   */
  public seal(bookmark: Bookmark): { ciphertext: string; nonce: string } {
    if (!this.activeVaultMasterKey) {
      throw new Error('Cannot seal bookmark: Vault is locked.');
    }
    const recordKey = deriveRecordKey(this.activeVaultMasterKey, bookmark.id);
    return sealRecord(recordKey, bookmark);
  }

  /**
   * Unseals a vault bookmark ciphertext with the active Vault Master Key.
   */
  public unseal(ciphertext: string, nonce: string, entityId: string): Bookmark | null {
    if (!this.activeVaultMasterKey) {
      return null;
    }
    const recordKey = deriveRecordKey(this.activeVaultMasterKey, entityId);
    const unsealed = unsealRecord<Bookmark>(recordKey, ciphertext, nonce);
    return unsealed.data;
  }

  /**
   * Enables cross-device sync on an existing vault using a sync passphrase and the user's current secret.
   * Automatically upgrades the wrapping envelope to Argon2id v2 with a fresh random salt.
   */
  public enableSync(
    passphrase: string,
    masterKey: Uint8Array,
    userSecret: string,
    config: VaultConfig,
  ): VaultConfig {
    if (!this.activeVaultMasterKey) {
      throw new Error('Cannot enable sync: Vault is locked.');
    }

    if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
      throw new Error('Master key must be exactly 32 bytes');
    }

    const currentMode = getVaultUnlockMode(config);
    if (!isValidVaultSecret(userSecret, currentMode)) {
      throw new Error(
        currentMode === 'password'
          ? 'Valid Vault password required to enable sync'
          : 'Valid 7-digit PIN required to enable sync',
      );
    }

    const parts = (config.encryptedVaultKeyWithPin || '').split(':');
    if (parts.length !== 2 || !config.pinSalt) {
      throw new Error('Vault unlock configuration is invalid.');
    }

    const oldSalt = hexToUint8Array(config.pinSalt);
    const oldKek = deriveKekForConfig(userSecret, oldSalt, config);
    const newSalt = generateVaultSalt();
    const newKek = deriveVaultKekArgon2id(
      userSecret,
      newSalt,
      currentMode,
      DEFAULT_VAULT_ARGON2_PARAMS,
    );
    try {
      // Verify the supplied secret actually unwraps the current vault key so a typo
      // can never silently re-wrap the vault under an unintended secret.
      const verifyCheck = unwrapVaultKey(parts[0]!, parts[1]!, oldKek);
      if (!verifyCheck.data) {
        throw new Error(
          currentMode === 'password' ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.',
        );
      }
      verifyCheck.data.fill(0);

      // Deterministically derive v2 Argon2id synced vault master key and zero the prior key.
      const syncSalt = deriveDeterministicSyncSalt(masterKey);
      const syncedVaultMasterKey = deriveVaultMasterKeyFromPassphraseV2(
        passphrase,
        masterKey,
        syncSalt,
        DEFAULT_VAULT_ARGON2_PARAMS,
      );
      try {
        const wrappedKey = wrapVaultKey(syncedVaultMasterKey, newKek);
        this.setActiveKey(new Uint8Array(syncedVaultMasterKey));

        // The synced Vault Key differs from the local-only key, so any existing
        // passkey envelope (wrapping the old key) must be removed and re-enrolled.
        const { passkeyUnlock: _stalePasskey, ...configWithoutPasskey } = config;
        return {
          ...configWithoutPasskey,
          unlockMode: currentMode,
          kdfVersion: 2,
          kdfAlgorithm: 'argon2id',
          kdfParams: { ...DEFAULT_VAULT_ARGON2_PARAMS },
          pinSalt: uint8ArrayToHex(newSalt),
          pinHash: '',
          isSyncEnabled: true,
          syncPassphraseSalt: uint8ArrayToHex(syncSalt),
          encryptedVaultKeyWithPin: `${wrappedKey.ciphertext}:${wrappedKey.nonce}`,
        };
      } finally {
        syncedVaultMasterKey.fill(0);
      }
    } finally {
      oldKek.fill(0);
      newKek.fill(0);
    }
  }

  /**
   * Verifies the current unlock secret and re-wraps the existing Vault Master Key
   * under a new secret (password or PIN) using Argon2id v2 and a fresh random salt.
   * Preserves all sealed vault bookmarks and passkey unlock without key rotation.
   */
  public changeUnlockSecret(
    currentSecret: string,
    newSecret: string,
    config: VaultConfig,
    options?: VaultSecretOptions,
  ): VaultConfig {
    if (!config.isConfigured || !config.pinSalt || !config.encryptedVaultKeyWithPin) {
      throw new Error('Private Vault is not configured.');
    }

    const currentMode = getVaultUnlockMode(config);
    if (!isValidVaultSecret(currentSecret, currentMode)) {
      throw new Error(
        currentMode === 'password' ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.',
      );
    }

    const parts = config.encryptedVaultKeyWithPin.split(':');
    if (parts.length !== 2) {
      throw new Error('Vault unlock configuration is invalid.');
    }

    const currentSalt = hexToUint8Array(config.pinSalt);
    const currentKek = deriveKekForConfig(currentSecret, currentSalt, config);
    try {
      const unwrapped = unwrapVaultKey(parts[0]!, parts[1]!, currentKek);
      if (!unwrapped.data) {
        throw new Error(
          currentMode === 'password' ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.',
        );
      }
      try {
        return this.rewrapWithSecret(unwrapped.data, newSecret, config, options);
      } finally {
        unwrapped.data.fill(0);
      }
    } finally {
      currentKek.fill(0);
    }
  }

  /**
   * Re-wraps a known Vault Master Key under a new secret (strong password or 7-digit PIN)
   * using Argon2id v2 and a fresh random salt, preserving existing sync settings.
   */
  public rewrapWithSecret(
    vaultMasterKey: Uint8Array,
    newSecret: string,
    baseConfig: VaultConfig,
    options?: VaultSecretOptions,
  ): VaultConfig {
    if (!(vaultMasterKey instanceof Uint8Array) || vaultMasterKey.byteLength !== 32) {
      throw new Error('Vault key must be exactly 32 bytes');
    }
    const unlockMode = resolveSetupUnlockMode(newSecret, options);
    if (!isValidVaultSecret(newSecret, unlockMode)) {
      throw new Error(
        unlockMode === 'password'
          ? 'Vault password must be at least 12 characters long and not purely numeric'
          : 'PIN must be exactly 7 numeric digits',
      );
    }
    const newSalt = generateVaultSalt();
    const newKek = deriveVaultKekArgon2id(
      newSecret,
      newSalt,
      unlockMode,
      DEFAULT_VAULT_ARGON2_PARAMS,
    );
    try {
      const wrappedKey = wrapVaultKey(vaultMasterKey, newKek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));
      return {
        ...baseConfig,
        isConfigured: true,
        unlockMode,
        kdfVersion: 2,
        kdfAlgorithm: 'argon2id',
        kdfParams: { ...DEFAULT_VAULT_ARGON2_PARAMS },
        pinSalt: uint8ArrayToHex(newSalt),
        pinHash: '',
        failedAttempts: 0,
        encryptedVaultKeyWithPin: `${wrappedKey.ciphertext}:${wrappedKey.nonce}`,
      };
    } finally {
      newKek.fill(0);
    }
  }

  /**
   * Re-wraps a known Vault Master Key under a new 7-digit PIN, preserving
   * existing encryption/sync settings. Used by Recovery Kit restoration.
   */
  public rewrapWithPin(
    vaultMasterKey: Uint8Array,
    newPin: string,
    baseConfig: VaultConfig,
  ): VaultConfig {
    return this.rewrapWithSecret(vaultMasterKey, newPin, baseConfig, { unlockMode: 'pin' });
  }

  /**
   * Restores a paired cloud vault on another device using the sync passphrase
   * and sets a local unlock secret (strong password or 7-digit PIN) wrapped with Argon2id v2.
   */
  public restoreFromSync(
    passphrase: string,
    masterKey: Uint8Array,
    localSecret: string,
    options?: VaultRestoreOptions,
  ): VaultConfig {
    if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
      throw new Error('Master key must be exactly 32 bytes');
    }
    const unlockMode = resolveSetupUnlockMode(localSecret, options);
    const useLegacySync = options?.kdfVersion === 1;
    const syncSalt = useLegacySync ? masterKey.slice(0, 16) : deriveDeterministicSyncSalt(masterKey);
    const vaultMasterKey = useLegacySync
      ? deriveVaultMasterKeyFromPassphrase(passphrase, masterKey)
      : deriveVaultMasterKeyFromPassphraseV2(
          passphrase,
          masterKey,
          syncSalt,
          DEFAULT_VAULT_ARGON2_PARAMS,
        );
    const pinSalt = generateVaultSalt();
    const localKek = deriveVaultKekArgon2id(
      localSecret,
      pinSalt,
      unlockMode,
      DEFAULT_VAULT_ARGON2_PARAMS,
    );
    try {
      const wrappedKey = wrapVaultKey(vaultMasterKey, localKek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));

      return {
        isConfigured: true,
        unlockMode,
        kdfVersion: 2,
        kdfAlgorithm: 'argon2id',
        kdfParams: { ...DEFAULT_VAULT_ARGON2_PARAMS },
        pinSalt: uint8ArrayToHex(pinSalt),
        pinHash: '',
        wipeAfterAttempts: 5,
        failedAttempts: 0,
        isSyncEnabled: true,
        syncPassphraseSalt: uint8ArrayToHex(syncSalt),
        encryptedVaultKeyWithPin: `${wrappedKey.ciphertext}:${wrappedKey.nonce}`,
        autoLockTimeoutMinutes: 5,
      };
    } finally {
      vaultMasterKey.fill(0);
      localKek.fill(0);
    }
  }

  /**
   * Destroys all vault session data and wipes active memory.
   */
  public wipe(): void {
    this.lock();
  }
}
