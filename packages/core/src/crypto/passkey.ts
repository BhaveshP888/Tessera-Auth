import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import type { PasskeyUnlockConfig } from '@tessera/schemas';
import { base64ToUint8Array, uint8ArrayToBase64 } from './keys.js';
import { wrapVaultKey, unwrapVaultKey, generateVaultSalt } from './vault.js';

const VAULT_KEY_LENGTH = 32;
const PASSKEY_SALT_LENGTH = 16;
const MIN_PRF_OUTPUT_LENGTH = 32;
const PASSKEY_INFO = new TextEncoder().encode('tessera-vault-passkey-v1');

export interface CreatePasskeyEnvelopeParams {
  vaultMasterKey: Uint8Array;
  prfOutput: Uint8Array;
  credentialId: string;
  prfSalt?: string;
  rpId?: string;
  label?: string;
  now?: Date;
}

export type CreatePasskeyEnvelopeResult =
  | { success: true; config: PasskeyUnlockConfig }
  | { success: false; error: string };

export type UnwrapPasskeyVaultKeyResult =
  | { success: true; vaultMasterKey: Uint8Array }
  | { success: false; error: string };

/**
 * Derives a 256-bit wrapping key from a WebAuthn PRF output and a random salt.
 */
export function derivePasskeyVaultKey(
  prfOutput: Uint8Array,
  salt: Uint8Array,
): Uint8Array {
  if (!(prfOutput instanceof Uint8Array) || prfOutput.byteLength < MIN_PRF_OUTPUT_LENGTH) {
    throw new Error('Passkey PRF output must be at least 32 bytes.');
  }
  if (!(salt instanceof Uint8Array) || salt.byteLength < PASSKEY_SALT_LENGTH) {
    throw new Error('Passkey salt must be at least 16 bytes.');
  }
  return hkdf(sha256, prfOutput, salt, PASSKEY_INFO, 32);
}

/**
 * Wraps the vault master key using a WebAuthn PRF output. Only ciphertext and
 * public metadata are stored in VaultConfig.
 */
export function createPasskeyVaultEnvelope(
  params: CreatePasskeyEnvelopeParams,
): CreatePasskeyEnvelopeResult {
  const { vaultMasterKey, prfOutput, credentialId } = params;
  if (!(vaultMasterKey instanceof Uint8Array) || vaultMasterKey.byteLength !== VAULT_KEY_LENGTH) {
    return { success: false, error: 'Vault key must be exactly 32 bytes.' };
  }
  const cleanCredentialId = (credentialId || '').trim();
  if (!cleanCredentialId) {
    return { success: false, error: 'Passkey credential id is required.' };
  }

  let wrappingKey: Uint8Array | null = null;
  try {
    const salt = generateVaultSalt();
    wrappingKey = derivePasskeyVaultKey(prfOutput, salt);
    const wrapped = wrapVaultKey(vaultMasterKey, wrappingKey);
    const now = params.now ?? new Date();
    const rpId = params.rpId?.trim();
    const prfSalt = params.prfSalt?.trim();
    const label = params.label?.trim().slice(0, 64);
    const config: PasskeyUnlockConfig = {
      credentialId: cleanCredentialId,
      ...(rpId ? { rpId } : {}),
      salt: uint8ArrayToBase64(salt),
      ...(prfSalt ? { prfSalt } : {}),
      wrappedVaultKey: wrapped.ciphertext,
      wrappedVaultKeyNonce: wrapped.nonce,
      createdAt: now.toISOString(),
      ...(label ? { label } : {}),
    };
    return { success: true, config };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to create passkey envelope.',
    };
  } finally {
    wrappingKey?.fill(0);
  }
}

/**
 * Attempts to unwrap the vault master key from a passkey envelope using the
 * PRF output returned by the authenticator.
 */
export function unwrapPasskeyVaultKey(
  config: PasskeyUnlockConfig,
  prfOutput: Uint8Array,
): UnwrapPasskeyVaultKeyResult {
  let salt: Uint8Array;
  try {
    salt = base64ToUint8Array(config.salt);
  } catch {
    return { success: false, error: 'Passkey verification failed.' };
  }
  if (salt.byteLength !== PASSKEY_SALT_LENGTH) {
    return { success: false, error: 'Passkey verification failed.' };
  }

  let wrappingKey: Uint8Array | null = null;
  try {
    wrappingKey = derivePasskeyVaultKey(prfOutput, salt);
    const unwrapped = unwrapVaultKey(
      config.wrappedVaultKey,
      config.wrappedVaultKeyNonce,
      wrappingKey,
    );
    if (!unwrapped.data) {
      return { success: false, error: 'Passkey verification failed.' };
    }
    return { success: true, vaultMasterKey: unwrapped.data };
  } catch {
    return { success: false, error: 'Passkey verification failed.' };
  } finally {
    wrappingKey?.fill(0);
  }
}
