import { RecoveryKitSchema, type RecoveryKit } from '@tessera/schemas';
import { base64ToUint8Array, uint8ArrayToBase64 } from './keys.js';
import { sealRecord, unsealRecord } from './cipher.js';
import {
  derivePassphraseKey,
  generateVaultSalt,
  isValidSyncPassphrase,
} from './vault.js';

const RECOVERY_KEY_LENGTH = 32;
const RECOVERY_SALT_LENGTH = 16;
const RECOVERY_PAYLOAD_FORMAT = 'tessera-vault-recovery-payload';

export interface RecoveryPayload {
  format: typeof RECOVERY_PAYLOAD_FORMAT;
  version: 1;
  vaultMasterKey: string;
  createdAt: string;
}

export type CreateRecoveryKitResult =
  | { success: true; kit: RecoveryKit }
  | { success: false; error: string };

export type DecryptRecoveryKitResult =
  | { success: true; vaultMasterKey: Uint8Array }
  | { success: false; error: string };

/**
 * Creates a portable Vault Recovery Kit. The vault master key is sealed with
 * a key derived from a strong passphrase via PBKDF2-SHA256; the resulting kit
 * contains only ciphertext and KDF metadata.
 */
export function createVaultRecoveryKit(
  vaultMasterKey: Uint8Array,
  passphrase: string,
  now: Date = new Date(),
): CreateRecoveryKitResult {
  if (!(vaultMasterKey instanceof Uint8Array) || vaultMasterKey.byteLength !== RECOVERY_KEY_LENGTH) {
    return { success: false, error: 'Vault key must be exactly 32 bytes.' };
  }
  if (!isValidSyncPassphrase(passphrase)) {
    return {
      success: false,
      error: 'Recovery passphrase must be at least 12 characters long and not purely numeric.',
    };
  }

  let derivedKey: Uint8Array | null = null;
  try {
    const salt = generateVaultSalt();
    derivedKey = derivePassphraseKey(passphrase, salt);
    const payload: RecoveryPayload = {
      format: RECOVERY_PAYLOAD_FORMAT,
      version: 1,
      vaultMasterKey: uint8ArrayToBase64(vaultMasterKey),
      createdAt: now.toISOString(),
    };
    const sealed = sealRecord(derivedKey, payload);
    const kit: RecoveryKit = {
      format: 'tessera-vault-recovery-kit',
      version: 1,
      createdAt: now.toISOString(),
      kdf: {
        algorithm: 'PBKDF2-SHA256',
        iterations: 200_000,
        salt: uint8ArrayToBase64(salt),
      },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
    };
    return { success: true, kit };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to create recovery kit.',
    };
  } finally {
    derivedKey?.fill(0);
  }
}

/**
 * Decrypts a Recovery Kit envelope using the recovery passphrase. Returns a
 * generic error for malformed kits or incorrect passphrases.
 */
export function decryptVaultRecoveryKit(
  rawKit: string | unknown,
  passphrase: string,
): DecryptRecoveryKitResult {
  if (!isValidSyncPassphrase(passphrase)) {
    return {
      success: false,
      error: 'Recovery passphrase must be at least 12 characters long and not purely numeric.',
    };
  }

  let parsedJson: unknown = rawKit;
  if (typeof rawKit === 'string') {
    try {
      parsedJson = JSON.parse(rawKit);
    } catch {
      return { success: false, error: 'Invalid recovery kit or passphrase.' };
    }
  }

  const parsed = RecoveryKitSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { success: false, error: 'Invalid recovery kit or passphrase.' };
  }
  const kit = parsed.data;

  let salt: Uint8Array;
  try {
    salt = base64ToUint8Array(kit.kdf.salt);
  } catch {
    return { success: false, error: 'Invalid recovery kit or passphrase.' };
  }
  if (salt.byteLength !== RECOVERY_SALT_LENGTH) {
    return { success: false, error: 'Invalid recovery kit or passphrase.' };
  }

  let derivedKey: Uint8Array | null = null;
  try {
    derivedKey = derivePassphraseKey(passphrase, salt);
    const unsealed = unsealRecord<RecoveryPayload>(derivedKey, kit.ciphertext, kit.nonce);
    if (!unsealed.data) {
      return { success: false, error: 'Invalid recovery kit or passphrase.' };
    }
    const payload = unsealed.data;
    if (
      payload?.format !== RECOVERY_PAYLOAD_FORMAT ||
      payload?.version !== 1 ||
      typeof payload.vaultMasterKey !== 'string'
    ) {
      return { success: false, error: 'Invalid recovery kit or passphrase.' };
    }
    const vaultMasterKey = base64ToUint8Array(payload.vaultMasterKey);
    if (vaultMasterKey.byteLength !== RECOVERY_KEY_LENGTH) {
      vaultMasterKey.fill(0);
      return { success: false, error: 'Invalid recovery kit or passphrase.' };
    }
    return { success: true, vaultMasterKey };
  } catch {
    return { success: false, error: 'Invalid recovery kit or passphrase.' };
  } finally {
    derivedKey?.fill(0);
  }
}

export function serializeVaultRecoveryKit(kit: RecoveryKit): string {
  return JSON.stringify(kit, null, 2);
}
