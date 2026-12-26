import type { Bookmark, VaultConfig } from '@tessera/schemas';
import {
  generateVaultSalt,
  generateVaultMasterKey,
  derivePinKey,
  derivePinKeyAsync,
  deriveVaultMasterKeyFromPassphrase,
  deriveVaultMasterKeyFromPassphraseAsync,
  computeSecretHash,
  wrapVaultKey,
  unwrapVaultKey,
  isValidPin,
} from './vault.js';
import { deriveRecordKey, uint8ArrayToHex, hexToUint8Array } from './keys.js';
import { sealRecord, unsealRecord } from './cipher.js';

export interface IVaultSessionManager {
  isUnlocked(): boolean;
  setup(pin: string, passphrase?: string, masterKey?: Uint8Array): VaultConfig;
  unlock(pin: string, config: VaultConfig): boolean;
  restoreSessionKey(key: Uint8Array): void;
  lock(): void;
  seal(bookmark: Bookmark): { ciphertext: string; nonce: string };
  unseal(ciphertext: string, nonce: string, entityId: string): Bookmark | null;
  enableSync(passphrase: string, masterKey: Uint8Array, userPin: string, config: VaultConfig): VaultConfig;
  restoreFromSync(passphrase: string, masterKey: Uint8Array, localPin: string): VaultConfig;
  wipe(): void;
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
   * Hardware-accelerated asynchronous unlock using Web Crypto API.
   */
  public async unlockAsync(pin: string, config: VaultConfig): Promise<boolean> {
    if (!config.isConfigured || !config.pinSalt || !config.encryptedVaultKeyWithPin) {
      return false;
    }

    if (!isValidPin(pin)) {
      return false;
    }

    let salt: Uint8Array;
    try {
      salt = hexToUint8Array(config.pinSalt);
    } catch {
      return false;
    }
    const pinKek = await derivePinKeyAsync(pin, salt);
    try {
      const parts = (config.encryptedVaultKeyWithPin || '').split(':');
      if (parts.length !== 2) return false;

      const [ciphertextB64, nonceB64] = parts;
      const unwrapResult = unwrapVaultKey(
        ciphertextB64!,
        nonceB64!,
        pinKek,
      );

      if (!unwrapResult.data) {
        return false;
      }

      this.setActiveKey(unwrapResult.data);
      return true;
    } finally {
      pinKek.fill(0);
    }
  }

  /**
   * Initializes a brand-new Private Vault with a 7-digit numeric PIN
   * and optional multi-device sync passphrase.
   */
  public setup(pin: string, passphrase?: string, masterKey?: Uint8Array): VaultConfig {
    const pinSalt = generateVaultSalt();
    const pinKek = derivePinKey(pin, pinSalt);
    try {
      let vaultMasterKey: Uint8Array;
      let isSyncEnabled = false;
      let syncPassphraseSalt: string | undefined = undefined;

      if (passphrase && masterKey) {
        if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
          throw new Error('Master key must be exactly 32 bytes');
        }
        vaultMasterKey = deriveVaultMasterKeyFromPassphrase(passphrase, masterKey);
        isSyncEnabled = true;
        syncPassphraseSalt = uint8ArrayToHex(pinSalt);
      } else {
        vaultMasterKey = generateVaultMasterKey();
      }

      const wrappedKeyPin = wrapVaultKey(vaultMasterKey, pinKek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));
      vaultMasterKey.fill(0);

      return {
        isConfigured: true,
        pinSalt: uint8ArrayToHex(pinSalt),
        pinHash: '',
        wipeAfterAttempts: 5,
        failedAttempts: 0,
        isSyncEnabled,
        syncPassphraseSalt,
        encryptedVaultKeyWithPin: `${wrappedKeyPin.ciphertext}:${wrappedKeyPin.nonce}`,
        autoLockTimeoutMinutes: 5,
      };
    } finally {
      pinKek.fill(0);
    }
  }

  /**
   * Unlocks the vault using the user's 7-digit numeric PIN.
   * Cryptographically verifies validity via XChaCha20-Poly1305 MAC tag
   * to eliminate offline cracking hash oracles.
   */
  public unlock(pin: string, config: VaultConfig): boolean {
    if (!config.isConfigured || !config.pinSalt || !config.encryptedVaultKeyWithPin) {
      return false;
    }

    if (!isValidPin(pin)) {
      return false;
    }

    let salt: Uint8Array;
    try {
      salt = hexToUint8Array(config.pinSalt);
    } catch {
      return false;
    }
    const pinKek = derivePinKey(pin, salt);
    try {
      const parts = (config.encryptedVaultKeyWithPin || '').split(':');
      if (parts.length !== 2) return false;

      const [ciphertextB64, nonceB64] = parts;
      const unwrapResult = unwrapVaultKey(
        ciphertextB64!,
        nonceB64!,
        pinKek,
      );

      if (!unwrapResult.data) {
        return false;
      }

      this.setActiveKey(unwrapResult.data);
      return true;
    } finally {
      pinKek.fill(0);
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
   * Enables cross-device sync on an existing vault using a sync passphrase and the user's PIN.
   */
  public enableSync(
    passphrase: string,
    masterKey: Uint8Array,
    userPin: string,
    config: VaultConfig,
  ): VaultConfig {
    if (!this.activeVaultMasterKey) {
      throw new Error('Cannot enable sync: Vault is locked.');
    }

    if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
      throw new Error('Master key must be exactly 32 bytes');
    }

    if (!isValidPin(userPin)) {
      throw new Error('Valid 7-digit PIN required to enable sync');
    }

    const pinParts = (config.encryptedVaultKeyWithPin || '').split(':');
    if (pinParts.length !== 2 || !config.pinSalt) {
      throw new Error('Vault PIN configuration is invalid.');
    }

    const pinSalt = hexToUint8Array(config.pinSalt);
    const realPinKek = derivePinKey(userPin, pinSalt);
    try {
      // Verify the supplied PIN actually unwraps the current vault key so a typo
      // can never silently re-wrap the vault under an unintended PIN.
      const verifyCheck = unwrapVaultKey(pinParts[0]!, pinParts[1]!, realPinKek);
      if (!verifyCheck.data) {
        throw new Error('Incorrect 7-digit PIN.');
      }
      verifyCheck.data.fill(0);

      // Deterministically derive synced vault master key and zero the prior key.
      const syncedVaultMasterKey = deriveVaultMasterKeyFromPassphrase(passphrase, masterKey);
      try {
        const wrappedKeyPin = wrapVaultKey(syncedVaultMasterKey, realPinKek);
        this.setActiveKey(new Uint8Array(syncedVaultMasterKey));

        // The synced Vault Key differs from the local-only key, so any existing
        // passkey envelope (wrapping the old key) must be removed and re-enrolled.
        const { passkeyUnlock: _stalePasskey, ...configWithoutPasskey } = config;
        return {
          ...configWithoutPasskey,
          isSyncEnabled: true,
          syncPassphraseSalt: config.pinSalt,
          encryptedVaultKeyWithPin: `${wrappedKeyPin.ciphertext}:${wrappedKeyPin.nonce}`,
        };
      } finally {
        syncedVaultMasterKey.fill(0);
      }
    } finally {
      realPinKek.fill(0);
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
    if (!(vaultMasterKey instanceof Uint8Array) || vaultMasterKey.byteLength !== 32) {
      throw new Error('Vault key must be exactly 32 bytes');
    }
    if (!isValidPin(newPin)) {
      throw new Error('PIN must be exactly 7 numeric digits');
    }
    const pinSalt = generateVaultSalt();
    const pinKek = derivePinKey(newPin, pinSalt);
    try {
      const wrappedKeyPin = wrapVaultKey(vaultMasterKey, pinKek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));
      return {
        ...baseConfig,
        isConfigured: true,
        pinSalt: uint8ArrayToHex(pinSalt),
        pinHash: '',
        failedAttempts: 0,
        encryptedVaultKeyWithPin: `${wrappedKeyPin.ciphertext}:${wrappedKeyPin.nonce}`,
      };
    } finally {
      pinKek.fill(0);
    }
  }

  /**
   * Restores a paired cloud vault on another device using the sync passphrase and sets a local PIN.
   */
  public restoreFromSync(passphrase: string, masterKey: Uint8Array, localPin: string): VaultConfig {
    if (!(masterKey instanceof Uint8Array) || masterKey.byteLength !== 32) {
      throw new Error('Master key must be exactly 32 bytes');
    }
    const vaultMasterKey = deriveVaultMasterKeyFromPassphrase(passphrase, masterKey);
    const pinSalt = generateVaultSalt();
    const pinKek = derivePinKey(localPin, pinSalt);
    try {
      const wrappedKeyPin = wrapVaultKey(vaultMasterKey, pinKek);
      this.setActiveKey(new Uint8Array(vaultMasterKey));

      return {
        isConfigured: true,
        pinSalt: uint8ArrayToHex(pinSalt),
        pinHash: '',
        wipeAfterAttempts: 5,
        failedAttempts: 0,
        isSyncEnabled: true,
        syncPassphraseSalt: uint8ArrayToHex(pinSalt),
        encryptedVaultKeyWithPin: `${wrappedKeyPin.ciphertext}:${wrappedKeyPin.nonce}`,
        autoLockTimeoutMinutes: 5,
      };
    } finally {
      vaultMasterKey.fill(0);
      pinKek.fill(0);
    }
  }

  /**
   * Destroys all vault session data and wipes active memory.
   */
  public wipe(): void {
    this.lock();
  }
}
