import { z } from 'zod';

/**
 * Valid account username (lowercase alphanumeric with `.`, `_`, or `-`, no `@`).
 */
export const UsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(
    /^[a-z0-9](?:[a-z0-9._-]{1,30}[a-z0-9])$/,
    'Username must start and end with a letter or number and contain only letters, numbers, dots, underscores, or hyphens',
  );
export type Username = z.infer<typeof UsernameSchema>;

export const MAX_AVATAR_DATA_URI_LENGTH = 32_000;

/**
 * Validated raster-only avatar data URI (no SVG, no external tracking URLs).
 */
export const AvatarDataUriSchema = z
  .string()
  .max(MAX_AVATAR_DATA_URI_LENGTH, 'Avatar image is too large (max ~24 KB compressed)')
  .regex(
    /^data:image\/(?:webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/,
    'Avatar must be a base64 WebP, JPEG, or PNG image',
  );

export const UpdateAvatarRequestSchema = z.object({
  avatarUrl: AvatarDataUriSchema.nullable(),
});
export type UpdateAvatarRequest = z.infer<typeof UpdateAvatarRequestSchema>;

/**
 * User representation returned to the client.
 */
export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  username: UsernameSchema.nullable().optional(),
  avatarUrl: AvatarDataUriSchema.nullable().optional(),
  kdfVersion: z.number().int().min(1).max(2).optional(),
  totpEnabled: z.boolean(),
  recoveryEmail: z.string().email().nullable().optional(),
  recoveryEmailVerified: z.boolean().optional(),
  hasRecoveryKey: z.boolean().optional(),
  recoveryUpdatedAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
});
export type User = z.infer<typeof UserSchema>;

/**
 * Shared 64-character hex SHA-256 authKeyHash validator.
 */
const AuthKeyHashSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/i, 'authKeyHash must be a 64-character hex SHA-256 digest');

const OtpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Verification code must be 6 digits');

const KdfUpgradeSchema = z.object({
  newKdfSalt: z.string().trim().min(16).max(128),
  newKdfVersion: z.literal(2),
  newAuthKeyHash: AuthKeyHashSchema,
  newWrappedMasterKey: z.string().min(1),
  newWrappedMasterKeyNonce: z.string().min(1),
});
export type KdfUpgradePayload = z.infer<typeof KdfUpgradeSchema>;

/**
 * Request to send an Email OTP for registration or verification.
 */
export const SendOtpRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  purpose: z
    .enum(['registration', 'email_change', 'recovery_email', 'account_recovery'])
    .default('registration'),
});
export type SendOtpRequest = z.infer<typeof SendOtpRequestSchema>;

/**
 * Account registration request.
 * Contains client-derived authKeyHash, the wrapped Master Key, and the verified email OTP.
 */
export const RegisterRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  authKeyHash: AuthKeyHashSchema, // SHA-256 of client authKey in hex
  wrappedMasterKey: z.string().min(1), // XChaCha20-Poly1305 encrypted masterKey
  wrappedMasterKeyNonce: z.string().min(1), // 24-byte nonce
  deviceId: z.string().min(1).max(128),
  deviceName: z.string().min(1).max(100).optional(),
  otpCode: z.string().length(6), // 6-digit numeric email verification code
  kdfSalt: z.string().trim().min(16).max(128).optional(),
  kdfVersion: z.union([z.literal(1), z.literal(2)]).optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

/**
 * Lookup opaque KDF parameters before login so username login never leaks email.
 */
export const LoginParamsRequestSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1).max(254),
});
export type LoginParamsRequest = z.infer<typeof LoginParamsRequestSchema>;

export const LoginParamsResponseSchema = z.object({
  kdfSalt: z.string().min(1),
  kdfVersion: z.union([z.literal(1), z.literal(2)]),
});
export type LoginParamsResponse = z.infer<typeof LoginParamsResponseSchema>;

/**
 * Account login request (supports legacy `email` or new `identifier` for email/username).
 */
export const LoginRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().optional(),
    identifier: z.string().trim().toLowerCase().min(1).max(254).optional(),
    authKeyHash: AuthKeyHashSchema,
    deviceId: z.string().min(1).max(128),
    deviceName: z.string().min(1).max(100).optional(),
  })
  .refine((data) => Boolean(data.email || data.identifier), {
    message: 'Either email or identifier (email/username) is required',
  });

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/**
 * Auth token payload returned on successful authentication.
 */
export const AuthResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresIn: z.number().int().positive(),
  user: UserSchema,
  wrappedMasterKey: z.string().min(1),
  wrappedMasterKeyNonce: z.string().min(1),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

/**
 * 2FA Challenge response returned when login requires a second factor.
 */
export const Challenge2FAResponseSchema = z.object({
  requires2FA: z.literal(true),
  challengeToken: z.string().min(1),
});
export type Challenge2FAResponse = z.infer<typeof Challenge2FAResponseSchema>;

/**
 * Verify 2FA code during login.
 */
export const Verify2FARequestSchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(6).max(16).transform((v) => v.trim().replace(/\s+/g, '')),
  deviceId: z.string().min(1),
});
export type Verify2FARequest = z.infer<typeof Verify2FARequestSchema>;

/**
 * Setup 2FA request (start).
 */
export const Setup2FAResponseSchema = z.object({
  secret: z.string().min(16),
  otpauthUri: z.string().url(),
  backupCodes: z.array(z.string()),
});
export type Setup2FAResponse = z.infer<typeof Setup2FAResponseSchema>;

/**
 * Enable 2FA request with verification of the first code.
 */
export const Enable2FARequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
  secret: z.string().min(16).max(128),
  code: z.string().length(6),
  backupCodes: z.array(z.string().min(6).max(32)).min(1).max(20),
});
export type Enable2FARequest = z.infer<typeof Enable2FARequestSchema>;

/**
 * Disable 2FA request (requires valid TOTP or backup code).
 */
export const Disable2FARequestSchema = z.object({
  code: z.string().min(6).max(16).transform((v) => v.trim().replace(/\s+/g, '')),
});
export type Disable2FARequest = z.infer<typeof Disable2FARequestSchema>;

/**
 * Token refresh request.
 */
export const RefreshTokenRequestSchema = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshTokenRequest = z.infer<typeof RefreshTokenRequestSchema>;

/**
 * Change password / re-wrap master key request.
 */
export const ChangePasswordRequestSchema = z.object({
  oldAuthKeyHash: AuthKeyHashSchema,
  newAuthKeyHash: AuthKeyHashSchema,
  newWrappedMasterKey: z.string().min(1),
  newWrappedMasterKeyNonce: z.string().min(1),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

/**
 * Set or change username. Accounts still on v1 KDF must supply a v2 opaque salt
 * upgrade so username login never exposes the account email.
 */
export const SetUsernameRequestSchema = z.object({
  username: UsernameSchema.nullable(),
  authKeyHash: AuthKeyHashSchema,
  kdfUpgrade: KdfUpgradeSchema.optional(),
});
export type SetUsernameRequest = z.infer<typeof SetUsernameRequestSchema>;

/**
 * Send OTP to verify ownership of a new primary email before changing it.
 */
export const SendEmailChangeOtpRequestSchema = z.object({
  newEmail: z.string().trim().toLowerCase().email(),
  authKeyHash: AuthKeyHashSchema,
});
export type SendEmailChangeOtpRequest = z.infer<typeof SendEmailChangeOtpRequestSchema>;

/**
 * Change primary email after verifying current password and OTP sent to newEmail.
 * Accounts still on v1 KDF supply a v2 opaque salt upgrade so future logins succeed.
 */
export const ChangeEmailRequestSchema = z.object({
  newEmail: z.string().trim().toLowerCase().email(),
  otpCode: OtpCodeSchema,
  authKeyHash: AuthKeyHashSchema,
  kdfUpgrade: KdfUpgradeSchema.optional(),
});
export type ChangeEmailRequest = z.infer<typeof ChangeEmailRequestSchema>;

/**
 * Backup recovery email verification.
 */
export const SendRecoveryEmailOtpRequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
  recoveryEmail: z.string().trim().toLowerCase().email(),
});
export type SendRecoveryEmailOtpRequest = z.infer<typeof SendRecoveryEmailOtpRequestSchema>;

export const VerifyRecoveryEmailRequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
  recoveryEmail: z.string().trim().toLowerCase().email(),
  otpCode: OtpCodeSchema,
});
export type VerifyRecoveryEmailRequest = z.infer<typeof VerifyRecoveryEmailRequestSchema>;

export const RemoveRecoveryEmailRequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
});
export type RemoveRecoveryEmailRequest = z.infer<typeof RemoveRecoveryEmailRequestSchema>;

/**
 * Store or rotate the Account Recovery Key envelope.
 */
export const SetRecoveryKeyRequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
  recoveryWrappedMasterKey: z.string().min(1),
  recoveryWrappedMasterKeyNonce: z.string().min(1),
  recoveryKeyHash: AuthKeyHashSchema,
});
export type SetRecoveryKeyRequest = z.infer<typeof SetRecoveryKeyRequestSchema>;

/**
 * Lossless account recovery (requires verified OTP to primary or backup email + Recovery Key).
 */
export const RecoverStartRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});
export type RecoverStartRequest = z.infer<typeof RecoverStartRequestSchema>;

export const RecoverFetchEnvelopeRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  otpCode: OtpCodeSchema,
  recoveryKeyHash: AuthKeyHashSchema,
});
export type RecoverFetchEnvelopeRequest = z.infer<typeof RecoverFetchEnvelopeRequestSchema>;

export const RecoverCompleteRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  otpCode: OtpCodeSchema,
  recoveryKeyHash: AuthKeyHashSchema,
  newKdfSalt: z.string().trim().min(16).max(128).optional(),
  newKdfVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  newAuthKeyHash: AuthKeyHashSchema,
  newWrappedMasterKey: z.string().min(1),
  newWrappedMasterKeyNonce: z.string().min(1),
});
export type RecoverCompleteRequest = z.infer<typeof RecoverCompleteRequestSchema>;

/**
 * Destructive account vault reset when both password and Recovery Key are lost.
 */
export const ResetAccountVaultRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  otpCode: OtpCodeSchema,
  totpCode: z
    .string()
    .min(6)
    .max(16)
    .transform((v) => v.trim().replace(/\s+/g, ''))
    .optional(),
  confirmReset: z.literal(true),
  newKdfSalt: z.string().trim().min(16).max(128).optional(),
  newKdfVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  newAuthKeyHash: AuthKeyHashSchema,
  newWrappedMasterKey: z.string().min(1),
  newWrappedMasterKeyNonce: z.string().min(1),
});
export type ResetAccountVaultRequest = z.infer<typeof ResetAccountVaultRequestSchema>;

/**
 * Permanently delete the user account and synced cloud data.
 */
export const DeleteAccountRequestSchema = z.object({
  authKeyHash: AuthKeyHashSchema,
  totpCode: z
    .string()
    .min(6)
    .max(16)
    .transform((v) => v.trim().replace(/\s+/g, ''))
    .optional(),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

export const LogoutRequestSchema = z.object({
  refreshToken: z.string().min(1).optional(),
  allDevices: z.boolean().optional(),
});
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>;
