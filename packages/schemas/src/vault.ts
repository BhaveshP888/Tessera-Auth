import { z } from 'zod';
import { HlcTimestampSchema } from './bookmarks.js';

export const PIN_REGEX = /^\d{7}$/;

/**
 * Validates a 7-digit numeric PIN.
 */
export const VaultPinSchema = z
  .string()
  .regex(PIN_REGEX, 'Vault PIN must be exactly 7 numeric digits (0-9)');

/**
 * Validates a strong passphrase for Vault Sync.
 * Enforces minimum 12 characters and rejects purely numeric sequences.
 */
export const VaultSyncPassphraseSchema = z
  .string()
  .min(12, 'Sync passphrase must be at least 12 characters long')
  .refine(
    (val) => !/^\d+$/.test(val),
    'Sync passphrase cannot be purely numeric. Use a passphrase with letters, words, or symbols.',
  );

/**
 * Local passkey-unlock envelope. The vault master key is wrapped with a key
 * derived from the authenticator's WebAuthn PRF output; no plaintext secret is
 * stored on disk.
 */
export const PasskeyUnlockConfigSchema = z.object({
  credentialId: z.string().min(1),
  rpId: z.string().min(1).optional(),
  salt: z.string().min(1),
  prfSalt: z.string().min(1).optional(),
  wrappedVaultKey: z.string().min(1),
  wrappedVaultKeyNonce: z.string().min(1),
  createdAt: z.string().datetime(),
  label: z.string().max(64).optional(),
});
export type PasskeyUnlockConfig = z.infer<typeof PasskeyUnlockConfigSchema>;

/**
 * Supported Private Vault unlock secret modes.
 * - 'password': strong password/passphrase (recommended; resists offline brute force)
 * - 'pin': 7-digit numeric PIN (convenience lock; limited brute-force resistance)
 */
export const VaultUnlockModeSchema = z.enum(['pin', 'password']);
export type VaultUnlockMode = z.infer<typeof VaultUnlockModeSchema>;

/**
 * Key derivation algorithm stored with the Vault configuration.
 */
export const VaultKdfAlgorithmSchema = z.enum(['pbkdf2-sha256', 'argon2id']);
export type VaultKdfAlgorithm = z.infer<typeof VaultKdfAlgorithmSchema>;

/**
 * Bounded Argon2id cost parameters persisted on v2 Vault configurations.
 */
export const VaultArgon2ParamsSchema = z.object({
  t: z.number().int().min(1).max(8),
  m: z.number().int().min(8192).max(262_144),
  p: z.number().int().min(1).max(4),
});
export type VaultArgon2Params = z.infer<typeof VaultArgon2ParamsSchema>;

/**
 * Vault configuration state.
 */
export const VaultConfigSchema = z.object({
  isConfigured: z.boolean().default(false),
  unlockMode: VaultUnlockModeSchema.optional(),
  kdfVersion: z.number().int().min(1).max(2).optional(),
  kdfAlgorithm: VaultKdfAlgorithmSchema.optional(),
  kdfParams: VaultArgon2ParamsSchema.optional(),
  pinSalt: z.string().default(''),
  pinHash: z.string().default(''),
  wipeAfterAttempts: z.number().int().min(0).max(10).default(5),
  failedAttempts: z.number().int().nonnegative().default(0),
  isSyncEnabled: z.boolean().default(false),
  syncPassphraseSalt: z.string().optional(),
  syncPassphraseHash: z.string().optional(),
  encryptedVaultKeyWithPin: z.string().default(''),
  encryptedVaultKeyWithPassphrase: z.string().optional(),
  autoLockTimeoutMinutes: z.number().int().min(1).max(60).default(5),
  passkeyUnlock: PasskeyUnlockConfigSchema.optional(),
  updatedAt: z.string().datetime().optional(),
  hlc: HlcTimestampSchema.optional(),
});
export type VaultConfig = z.infer<typeof VaultConfigSchema>;

/**
 * Portable, passphrase-encrypted Vault Recovery Kit envelope.
 * Contains only ciphertext; plaintext vault secrets never appear in the kit.
 */
export const RecoveryKitSchema = z.object({
  format: z.literal('tessera-vault-recovery-kit'),
  version: z.literal(1),
  createdAt: z.string().datetime(),
  kdf: z.object({
    algorithm: z.literal('PBKDF2-SHA256'),
    iterations: z.literal(200_000),
    salt: z.string().min(1),
  }),
  ciphertext: z.string().min(1),
  nonce: z.string().min(1),
});
export type RecoveryKit = z.infer<typeof RecoveryKitSchema>;

/**
 * Payload for initial Vault setup or changing PIN.
 */
export const VaultSetupInputSchema = z.object({
  pin: VaultPinSchema,
  wipeAfterAttempts: z.number().int().min(0).max(10).default(5),
  autoLockTimeoutMinutes: z.number().int().min(1).max(60).default(5),
});
export type VaultSetupInput = z.infer<typeof VaultSetupInputSchema>;

/**
 * Payload for unlocking the local Vault.
 */
export const VaultUnlockInputSchema = z.object({
  pin: VaultPinSchema,
});
export type VaultUnlockInput = z.infer<typeof VaultUnlockInputSchema>;

/**
 * Payload for enabling Vault Cloud Sync with a strong passphrase.
 */
export const VaultSyncEnableInputSchema = z.object({
  passphrase: VaultSyncPassphraseSchema,
});
export type VaultSyncEnableInput = z.infer<typeof VaultSyncEnableInputSchema>;
