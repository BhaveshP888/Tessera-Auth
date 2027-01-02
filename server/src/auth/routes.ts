import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import {
  RegisterRequestSchema,
  SendOtpRequestSchema,
  LoginParamsRequestSchema,
  LoginRequestSchema,
  Verify2FARequestSchema,
  Enable2FARequestSchema,
  Disable2FARequestSchema,
  RefreshTokenRequestSchema,
  ChangePasswordRequestSchema,
  SetUsernameRequestSchema,
  UpdateAvatarRequestSchema,
  SendEmailChangeOtpRequestSchema,
  ChangeEmailRequestSchema,
  SendRecoveryEmailOtpRequestSchema,
  VerifyRecoveryEmailRequestSchema,
  RemoveRecoveryEmailRequestSchema,
  SetRecoveryKeyRequestSchema,
  RecoverStartRequestSchema,
  RecoverFetchEnvelopeRequestSchema,
  RecoverCompleteRequestSchema,
  ResetAccountVaultRequestSchema,
  DeleteAccountRequestSchema,
  LogoutRequestSchema,
  type User,
} from '@tessera/schemas';
import {
  generateTotpSecret,
  generateTotpUri,
  verifyTotpCode,
  generateBackupCodes,
} from '@tessera/core';
import type { DbUser, ITesseraDatabase } from '../db/types.js';
import type { ICacheStore } from '../cache/redis.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  signAccessToken,
  verifyAccessToken,
  sign2FAChallengeToken,
  verify2FAChallengeToken,
  generateRefreshToken,
  hashRefreshToken,
} from './jwt.js';
import { hashAuthKey, verifyAuthKey, hashOtpCode, timingSafeHexEqual } from './hash.js';
import { verifyActiveAccessToken } from './session.js';
import { sendVerificationEmail } from './mailer.js';
import { encryptDatabaseSecret, decryptDatabaseSecret } from './secret-crypto.js';

export interface AuthContext {
  userId: string;
  email: string;
  deviceId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authContext?: AuthContext;
  }
}

const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_SECONDS = 15 * 60; // 15 minutes lockout
const MAX_2FA_ATTEMPTS = 5;
const TWO_FACTOR_WINDOW_SECONDS = 10 * 60;
const OTP_TTL_SECONDS = 10 * 60;
const MAX_OTP_ATTEMPTS = 5;
const RECOVERY_WINDOW_SECONDS = 15 * 60;
const MAX_RECOVERY_IP_ATTEMPTS = 15;
const EPHEMERAL_SALT_KEY = crypto.randomBytes(32);

function deriveFakeKdfSalt(identifier: string): string {
  const secret = process.env['JWT_SECRET'] || EPHEMERAL_SALT_KEY;
  return crypto
    .createHmac('sha256', secret)
    .update(`fake-kdf-salt:${identifier.toLowerCase().trim()}`)
    .digest('hex');
}

function formatUserProfile(user: DbUser): User {
  return {
    id: user.id,
    email: user.email,
    username: user.username ?? null,
    avatarUrl: user.avatar_url ?? null,
    kdfVersion: Number(user.kdf_version ?? 1) === 2 ? 2 : 1,
    totpEnabled: Boolean(user.totp_enabled),
    recoveryEmail: user.recovery_email ?? null,
    recoveryEmailVerified: Boolean(user.recovery_email_verified),
    hasRecoveryKey: Boolean(user.recovery_wrapped_master_key && user.recovery_key_hash),
    recoveryUpdatedAt: user.recovery_updated_at ?? null,
    createdAt: user.created_at,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === '23505' ||
    code === 'SQLITE_CONSTRAINT' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    /unique constraint|duplicate key/i.test(msg)
  );
}

interface CachedOtpRecord {
  otpCodeHash: string;
  attempts: number;
  expiresAt: string;
  expiresAtMs: number;
  lastSentAt: string;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashBackupCode(code: string): string {
  return crypto.createHash('sha256').update(code.trim().toLowerCase()).digest('hex');
}

/**
 * Constant-time backup code lookup. Scans all stored hashes so timing does not
 * leak the index of a matching code.
 */
function matchBackupCode(
  storedJson: string,
  code: string,
): { matched: boolean; remaining: string[] } {
  let stored: unknown;
  try {
    stored = JSON.parse(storedJson);
  } catch {
    return { matched: false, remaining: [] };
  }
  if (!Array.isArray(stored)) {
    return { matched: false, remaining: [] };
  }
  const hashes = stored.map((entry) => String(entry));
  const inputHash = hashBackupCode(code);
  let matchedIndex = -1;
  for (let i = 0; i < hashes.length; i++) {
    if (timingSafeHexEqual(inputHash, hashes[i]!)) {
      if (matchedIndex === -1) matchedIndex = i;
    }
  }
  if (matchedIndex === -1) {
    return { matched: false, remaining: hashes };
  }
  const remaining = hashes.filter((_, idx) => idx !== matchedIndex);
  return { matched: true, remaining };
}

export const registerAuthRoutes = (
  app: FastifyInstance,
  db: ITesseraDatabase,
  cache: ICacheStore,
): void => {
  // Checks that every request to a protected route carries a valid, unexpired
  // access token whose `token_version` still matches the user's current version
  // (bumping `token_version` logs out all old access tokens immediately).
  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Authorization header missing or invalid' });
    }

    const bearerToken = authHeader.slice(7).trim();
    const tokenPayload = await verifyActiveAccessToken(db, bearerToken);
    if (!tokenPayload) {
      return reply.status(401).send({ error: 'Access token is invalid or expired' });
    }

    request.authContext = {
      userId: tokenPayload.sub,
      email: tokenPayload.email,
      deviceId: tokenPayload.deviceId,
    };
  };

  const issueOtpForKey = async (
    otpKey: string,
    recipientEmail: string,
    purpose: string,
  ): Promise<{ ok: true; devOtp?: string } | { ok: false; status: number; error: string }> => {
    const existingOtp = cache.isRemote
      ? await cache.getJson<CachedOtpRecord>(`otp:${otpKey}`)
      : await db.getEmailOtp(otpKey);

    if (existingOtp) {
      const lastSentRaw = 'lastSentAt' in existingOtp ? existingOtp.lastSentAt : existingOtp.last_sent_at;
      const lastSent = new Date(lastSentRaw).getTime();
      if (Date.now() - lastSent < 45_000) {
        return { ok: false, status: 429, error: 'Please wait before requesting another code.' };
      }
    }

    const code = String(crypto.randomInt(100_000, 1_000_000));
    const expiresAtMs = Date.now() + OTP_TTL_SECONDS * 1000;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const otpCodeHash = hashOtpCode(code);

    if (cache.isRemote) {
      await cache.setJson(
        `otp:${otpKey}`,
        {
          otpCodeHash,
          attempts: 0,
          expiresAt,
          expiresAtMs,
          lastSentAt: new Date().toISOString(),
        } satisfies CachedOtpRecord,
        OTP_TTL_SECONDS,
      );
    } else {
      await db.upsertEmailOtp(otpKey, otpCodeHash, expiresAt);
    }

    const mailRes = await sendVerificationEmail({
      to: recipientEmail,
      code,
      expiresInMinutes: 10,
      purpose,
    });
    if (!mailRes.success) {
      return { ok: false, status: 500, error: mailRes.error || 'Failed to send verification code.' };
    }
    return { ok: true, ...(mailRes.devOtp ? { devOtp: mailRes.devOtp } : {}) };
  };

  const checkOtpForKey = async (
    otpKey: string,
    otpCode: string,
    burnOnSuccess: boolean,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> => {
    if (cache.isRemote) {
      const atomic = await cache.verifyOtpAtomic(
        `otp:${otpKey}`,
        hashOtpCode(otpCode),
        MAX_OTP_ATTEMPTS,
        burnOnSuccess,
        Date.now(),
      );
      if (atomic.status === 'ok') return { ok: true };
      if (atomic.status === 'missing') {
        return { ok: false, status: 400, error: 'No verification code found. Please request a new code.' };
      }
      if (atomic.status === 'expired') {
        return { ok: false, status: 400, error: 'Verification code has expired. Please request a new code.' };
      }
      if (atomic.status === 'locked') {
        return { ok: false, status: 429, error: 'Too many incorrect attempts. Please request a new code.' };
      }
      if (atomic.status === 'invalid') {
        const remaining = MAX_OTP_ATTEMPTS - atomic.attempts;
        return {
          ok: false,
          status: remaining > 0 ? 400 : 429,
          error:
            remaining > 0
              ? `Invalid verification code. ${remaining} attempt(s) remaining.`
              : 'Too many incorrect attempts. Please request a new code.',
        };
      }
      return { ok: false, status: 503, error: 'Verification service temporarily unavailable.' };
    }

    const otpRecord = await db.getEmailOtp(otpKey);
    if (!otpRecord) {
      return { ok: false, status: 400, error: 'No verification code found. Please request a new code.' };
    }
    if (new Date(otpRecord.expires_at) < new Date()) {
      await db.deleteEmailOtp(otpKey);
      return { ok: false, status: 400, error: 'Verification code has expired. Please request a new code.' };
    }
    if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
      await db.deleteEmailOtp(otpKey);
      return { ok: false, status: 429, error: 'Too many incorrect attempts. Please request a new code.' };
    }
    const isMatch = timingSafeHexEqual(hashOtpCode(otpCode), otpRecord.otp_code_hash);
    if (!isMatch) {
      const attempts = await db.incrementOtpAttempts(otpKey);
      const remaining = MAX_OTP_ATTEMPTS - attempts;
      return {
        ok: false,
        status: remaining > 0 ? 400 : 429,
        error:
          remaining > 0
            ? `Invalid verification code. ${remaining} attempt(s) remaining.`
            : 'Too many incorrect attempts. Please request a new code.',
      };
    }
    if (burnOnSuccess) await db.deleteEmailOtp(otpKey);
    return { ok: true };
  };

  // 0. Send Email Verification OTP
  app.post('/api/auth/register/send-otp', async (request, reply) => {
    try {
      const parsed = SendOtpRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { email, purpose } = parsed.data;
      const emailKey = sha256Hex(email.toLowerCase().trim());

      const requestsFromThisIp = await cache.incrementRateLimit(
        `rl:otp:ip:${request.ip}`,
        15 * 60,
      );
      if (requestsFromThisIp > 10) {
        reply.header('Retry-After', '900');
        return reply.status(429).send({
          error: 'Too many verification code requests from this IP. Please try again later.',
        });
      }

      const genericSentResponse = {
        success: true,
        message: 'If this email is eligible, a verification code has been sent.',
        expiresIn: OTP_TTL_SECONDS,
      };

      // Return the same response whether or not the account exists so callers
      // cannot guess which email addresses are already registered.
      const existingUser = await db.getUserByEmail(email);
      if (existingUser) {
        return reply.send(genericSentResponse);
      }

      const dailyRequestsForThisEmail = await cache.incrementRateLimit(
        `rl:otp:day:${emailKey}`,
        24 * 60 * 60,
      );
      if (dailyRequestsForThisEmail > 5) {
        reply.header('Retry-After', '3600');
        return reply.status(429).send({
          error: 'Daily verification code limit reached for this email.',
        });
      }

      // Rate-limit resend cooldown (60 seconds)
      if (cache.isRemote) {
        const cachedOtp = await cache.getJson<CachedOtpRecord>(`otp:${emailKey}`);
        if (cachedOtp) {
          const elapsedMs = Date.now() - new Date(cachedOtp.lastSentAt).getTime();
          if (elapsedMs < 60_000) {
            const remainingSec = Math.ceil((60_000 - elapsedMs) / 1000);
            reply.header('Retry-After', String(remainingSec));
            return reply.status(429).send({
              error: `Please wait ${remainingSec} seconds before requesting another verification code.`,
            });
          }
        }
      } else {
        const existingOtp = await db.getEmailOtp(email);
        if (existingOtp) {
          const elapsedMs = Date.now() - new Date(existingOtp.last_sent_at).getTime();
          const cooldownMs = 60 * 1000;
          if (elapsedMs < cooldownMs) {
            const remainingSec = Math.ceil((cooldownMs - elapsedMs) / 1000);
            reply.header('Retry-After', String(remainingSec));
            return reply.status(429).send({
              error: `Please wait ${remainingSec} seconds before requesting another verification code.`,
            });
          }
        }
      }

      // Generate cryptographically secure 6-digit numeric code (100000 - 999999)
      const code = crypto.randomInt(100000, 1000000).toString();
      const otpCodeHash = hashOtpCode(code);
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();

      if (cache.isRemote) {
        await cache.setJson(
          `otp:${emailKey}`,
          {
            otpCodeHash,
            attempts: 0,
            expiresAt,
            expiresAtMs: new Date(expiresAt).getTime(),
            lastSentAt: nowIso,
          } satisfies CachedOtpRecord,
          OTP_TTL_SECONDS,
        );
      } else {
        await db.upsertEmailOtp(email, otpCodeHash, expiresAt);
      }

      const mailRes = await sendVerificationEmail({
        to: email,
        code,
        expiresInMinutes: 10,
        purpose,
      });

      if (!mailRes.success) {
        return reply.status(500).send({ error: mailRes.error || 'Failed to dispatch verification email.' });
      }

      return reply.send({
        success: true,
        message: 'Verification code sent.',
        expiresIn: 600,
        ...(mailRes.devOtp ? { devOtp: mailRes.devOtp } : {}),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[Send OTP Error]:', message);
      return reply.status(500).send({
        error: 'Authentication service error.',
      });
    }
  });

  // 1. Register
  app.post('/api/auth/register', async (request, reply) => {
    const regIpAttempts = await cache.incrementRateLimit(
      `rl:register:ip:${request.ip}`,
      RECOVERY_WINDOW_SECONDS,
    );
    if (regIpAttempts > 20) {
      reply.header('Retry-After', String(RECOVERY_WINDOW_SECONDS));
      return reply.status(429).send({ error: 'Too many registration attempts. Please try again later.' });
    }

    const parsed = RegisterRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const {
      email,
      authKeyHash,
      wrappedMasterKey,
      wrappedMasterKeyNonce,
      deviceId,
      deviceName,
      otpCode,
      kdfSalt,
      kdfVersion,
    } = parsed.data;

    // Check existing email
    const existing = await db.getUserByEmail(email);
    if (existing) {
      return reply.status(409).send({ error: 'An account with this email already exists.' });
    }

    // Verify Email OTP
    const emailKey = sha256Hex(email.toLowerCase().trim());
    if (cache.isRemote) {
      const atomic = await cache.verifyOtpAtomic(
        `otp:${emailKey}`,
        hashOtpCode(otpCode),
        MAX_OTP_ATTEMPTS,
        true,
        Date.now(),
      );
      if (atomic.status !== 'ok') {
        if (atomic.status === 'missing') {
          return reply.status(400).send({
            error: 'No verification code found. Please request a verification code first.',
          });
        }
        if (atomic.status === 'expired') {
          return reply.status(400).send({
            error: 'Verification code has expired. Please request a new code.',
          });
        }
        if (atomic.status === 'locked') {
          return reply.status(429).send({
            error: 'Too many incorrect attempts. This code has been invalidated. Please request a new code.',
          });
        }
        if (atomic.status === 'invalid') {
          const remaining = MAX_OTP_ATTEMPTS - atomic.attempts;
          return reply.status(remaining > 0 ? 400 : 429).send({
            error:
              remaining > 0
                ? `Invalid verification code. ${remaining} attempts remaining.`
                : 'Too many incorrect attempts. Please request a new code.',
          });
        }
        return reply.status(503).send({ error: 'Verification service temporarily unavailable.' });
      }
    } else {
      const otpRecord = await db.getEmailOtp(email);
      if (!otpRecord) {
        return reply.status(400).send({
          error: 'No verification code found. Please request a verification code first.',
        });
      }

      if (new Date(otpRecord.expires_at) < new Date()) {
        await db.deleteEmailOtp(email);
        return reply.status(400).send({
          error: 'Verification code has expired. Please request a new code.',
        });
      }

      if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
        await db.deleteEmailOtp(email);
        return reply.status(429).send({
          error: 'Too many incorrect attempts. This code has been invalidated. Please request a new code.',
        });
      }

      const inputHash = hashOtpCode(otpCode);
      const isMatch = timingSafeHexEqual(inputHash, otpRecord.otp_code_hash);

      if (!isMatch) {
        const attempts = await db.incrementOtpAttempts(email);
        const remaining = MAX_OTP_ATTEMPTS - attempts;
        return reply.status(400).send({
          error:
            remaining > 0
              ? `Invalid verification code. ${remaining} attempts remaining.`
              : 'Too many incorrect attempts. Please request a new code.',
        });
      }

      // OTP verified successfully -> Burn OTP immediately
      await db.deleteEmailOtp(email);
    }

    // Hash authKeyHash using constant-memory HMAC-SHA256 verifier
    const { hashHex, saltHex } = hashAuthKey(authKeyHash);
    const userId = crypto.randomUUID();

    let user: Awaited<ReturnType<ITesseraDatabase['createUser']>>;
    try {
      user = await db.createUser({
        id: userId,
        email,
        kdfSalt: kdfVersion === 2 && kdfSalt ? kdfSalt : null,
        kdfVersion: kdfVersion === 2 && kdfSalt ? 2 : 1,
        authKeyHash: hashHex,
        authKeySalt: saltHex,
        wrappedMasterKey,
        wrappedMasterKeyNonce,
      });
    } catch (err: unknown) {
      const code = (err as { code?: unknown })?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        code === '23505' ||
        code === 'SQLITE_CONSTRAINT' ||
        code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        /unique constraint|duplicate key/i.test(msg)
      ) {
        return reply.status(409).send({ error: 'An account with this email already exists.' });
      }
      throw err;
    }

    // Register initial device
    await db.upsertDevice({
      id: deviceId,
      userId: user.id,
      name: deviceName || 'Primary Device',
    });

    // Issue tokens
    const accessToken = signAccessToken(
      user.id,
      user.email,
      deviceId,
      Number(user.token_version ?? 0),
    );
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await db.createSession({
      id: crypto.randomUUID(),
      userId: user.id,
      deviceId,
      refreshTokenHash,
      expiresAt,
    });

    return reply.status(201).send({
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: formatUserProfile(user),
      wrappedMasterKey: user.wrapped_master_key,
      wrappedMasterKeyNonce: user.wrapped_master_key_nonce,
    });
  });

  // 1.5 Lookup opaque KDF salt before login (never leaks email for username lookups)
  app.post('/api/auth/login/params', async (request, reply) => {
    const parsed = LoginParamsRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const ipHits = await cache.incrementRateLimit(
      `rl:login-params:ip:${request.ip}`,
      60,
    );
    if (ipHits > 60) {
      return reply.status(429).send({ error: 'Too many requests. Please try again shortly.' });
    }

    const identifier = parsed.data.identifier.trim().toLowerCase();
    const user = await db.getUserByIdentifier(identifier);
    if (user && Number(user.kdf_version ?? 1) === 2 && user.kdf_salt) {
      return reply.send({ kdfSalt: user.kdf_salt, kdfVersion: 2 });
    }
    if (user && identifier.includes('@')) {
      return reply.send({ kdfSalt: user.email, kdfVersion: 1 });
    }
    return reply.send({ kdfSalt: deriveFakeKdfSalt(identifier), kdfVersion: 2 });
  });

  // 2. Login (supports email or username via `identifier`, plus legacy `email`)
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = LoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { email, identifier, authKeyHash, deviceId, deviceName } = parsed.data;
    const normalizedIdentifier = (identifier || email || '').trim().toLowerCase();
    const limitKey = `rl:login:id:${sha256Hex(normalizedIdentifier)}`;

    const ipHits = await cache.incrementRateLimit(`rl:login:ip:${request.ip}`, LOGIN_LOCKOUT_SECONDS);
    if (ipHits > 20) {
      reply.header('Retry-After', String(LOGIN_LOCKOUT_SECONDS));
      return reply.status(429).send({
        error: 'Too many login attempts from this IP. Please try again later.',
      });
    }

    const priorFailures = (await cache.getJson<number>(limitKey)) ?? 0;
    if (priorFailures >= MAX_LOGIN_ATTEMPTS) {
      reply.header('Retry-After', String(LOGIN_LOCKOUT_SECONDS));
      return reply.status(429).send({
        error: 'Too many failed login attempts. Please wait 15 minute(s) before trying again.',
      });
    }

    const user = await db.getUserByIdentifier(normalizedIdentifier);
    if (!user) {
      await cache.incrementRateLimit(limitKey, LOGIN_LOCKOUT_SECONDS);
      return reply.status(401).send({ error: 'Invalid credentials.' });
    }

    const isValid = verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt);
    if (!isValid) {
      await cache.incrementRateLimit(limitKey, LOGIN_LOCKOUT_SECONDS);
      return reply.status(401).send({ error: 'Invalid credentials.' });
    }

    if (priorFailures > 0) {
      await cache.del(limitKey);
    }

    // Check if 2FA is required
    if (Boolean(user.totp_enabled) && user.totp_secret) {
      const challengeToken = sign2FAChallengeToken(user.id, user.email, deviceId);
      return reply.send({
        requires2FA: true,
        challengeToken,
      });
    }

    // Register/update device
    await db.upsertDevice({
      id: deviceId,
      userId: user.id,
      name: deviceName || 'Device',
    });

    // Issue tokens
    const accessToken = signAccessToken(
      user.id,
      user.email,
      deviceId,
      Number(user.token_version ?? 0),
    );
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await db.createSession({
      id: crypto.randomUUID(),
      userId: user.id,
      deviceId,
      refreshTokenHash,
      expiresAt,
    });

    return reply.send({
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: formatUserProfile(user),
      wrappedMasterKey: user.wrapped_master_key,
      wrappedMasterKeyNonce: user.wrapped_master_key_nonce,
    });
  });

  // 3. Verify 2FA
  app.post('/api/auth/2fa/verify', async (request, reply) => {
    const parsed = Verify2FARequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { challengeToken, code } = parsed.data;

    const challenge = verify2FAChallengeToken(challengeToken);
    if (!challenge) {
      return reply.status(401).send({ error: '2FA session has expired. Please log in again.' });
    }

    // Bind the issued session to the device recorded in the signed challenge token.
    if (parsed.data.deviceId !== challenge.deviceId) {
      return reply.status(400).send({ error: 'Device mismatch for 2FA challenge.' });
    }
    const deviceId = challenge.deviceId;

    const twoFactorKey = `rl:2fa:${challenge.sub}`;
    const currentAttempts = (await cache.getJson<number>(twoFactorKey)) ?? 0;
    if (currentAttempts >= MAX_2FA_ATTEMPTS) {
      return reply.status(429).send({
        error: 'Too many invalid 2FA verification attempts. Please log in again.',
      });
    }

    const user = await db.getUserById(challenge.sub);
    if (!user || !user.totp_secret) {
      return reply.status(401).send({ error: 'User account not found.' });
    }

    let decryptedTotpSecret: string;
    try {
      decryptedTotpSecret = decryptDatabaseSecret(user.totp_secret);
    } catch (err) {
      console.error('[2FA Verify] Failed to decrypt TOTP secret:', (err as Error).message);
      return reply.status(500).send({ error: 'Two-factor authentication is unavailable.' });
    }
    let isCodeValid = verifyTotpCode(decryptedTotpSecret, code);

    // If TOTP failed, check backup codes
    if (!isCodeValid && user.backup_codes) {
      const match = matchBackupCode(user.backup_codes, code);
      if (match.matched) {
        isCodeValid = true;
        // Burn the used backup code
        await db.updateUser(user.id, { backup_codes: JSON.stringify(match.remaining) });
      }
    }

    if (!isCodeValid) {
      const nextAttempts = await cache.incrementRateLimit(twoFactorKey, TWO_FACTOR_WINDOW_SECONDS);
      const remaining = MAX_2FA_ATTEMPTS - nextAttempts;
      if (remaining <= 0) {
        return reply.status(429).send({ error: 'Too many invalid 2FA verification attempts. Please log in again.' });
      }
      return reply.status(401).send({ error: `Invalid two-factor authentication code. ${remaining} attempt(s) remaining.` });
    }

    // Clear 2FA failed attempts on success
    await cache.del(twoFactorKey);

    // Register device
    await db.upsertDevice({
      id: deviceId,
      userId: user.id,
      name: 'Authenticated Device',
    });

    // Issue tokens
    const accessToken = signAccessToken(
      user.id,
      user.email,
      deviceId,
      Number(user.token_version ?? 0),
    );
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await db.createSession({
      id: crypto.randomUUID(),
      userId: user.id,
      deviceId,
      refreshTokenHash,
      expiresAt,
    });

    return reply.send({
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: formatUserProfile(user),
      wrappedMasterKey: user.wrapped_master_key,
      wrappedMasterKeyNonce: user.wrapped_master_key_nonce,
    });
  });

  // 4. Setup 2FA (Get Secret & QR URI)
  app.post(
    '/api/auth/2fa/setup',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { email } = request.authContext!;
      const secret = generateTotpSecret();
      const otpauthUri = generateTotpUri(secret, email);
      const backupCodes = generateBackupCodes(10);

      return reply.send({
        secret,
        otpauthUri,
        backupCodes,
      });
    },
  );

  // 5. Enable 2FA
  app.post(
    '/api/auth/2fa/enable',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = Enable2FARequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { authKeyHash, secret, code, backupCodes } = parsed.data;
      const { userId } = request.authContext!;

      const existingUser = await db.getUserById(userId);
      if (!existingUser) {
        return reply.status(404).send({ error: 'User not found.' });
      }
      if (!verifyAuthKey(authKeyHash, existingUser.auth_key_hash, existingUser.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }
      if (Boolean(existingUser.totp_enabled)) {
        return reply.status(409).send({
          error: '2FA is already enabled. Disable your existing 2FA before configuring a new secret.',
        });
      }

      // Verify the provided code against the provided secret before enabling
      const isVerified = verifyTotpCode(secret, code);
      if (!isVerified) {
        return reply.status(400).send({ error: 'Invalid verification code. Check your authenticator app.' });
      }

      // Hash backup codes before storing
      const hashedBackupCodes = backupCodes.map((c) => hashBackupCode(c));

      await db.updateUser(userId, {
        totp_secret: encryptDatabaseSecret(secret),
        totp_enabled: 1,
        backup_codes: JSON.stringify(hashedBackupCodes),
      });

      return reply.send({ success: true });
    },
  );

  // 6. Disable 2FA
  app.post(
    '/api/auth/2fa/disable',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = Disable2FARequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { code } = parsed.data;
      const { userId } = request.authContext!;
      const rateLimitKey = `rl:2fa-disable:${userId}`;
      const priorAttempts = (await cache.getJson<number>(rateLimitKey)) ?? 0;
      if (priorAttempts >= MAX_2FA_ATTEMPTS) {
        return reply.status(429).send({
          error: 'Too many invalid 2FA confirmation attempts. Please try again later.',
        });
      }

      const user = await db.getUserById(userId);

      if (!user || !user.totp_secret) {
        return reply.status(400).send({ error: '2FA is not enabled on this account.' });
      }

      let decryptedSecret: string;
      try {
        decryptedSecret = decryptDatabaseSecret(user.totp_secret);
      } catch (err) {
        console.error('[2FA Disable] Failed to decrypt TOTP secret:', (err as Error).message);
        return reply.status(500).send({ error: 'Two-factor authentication is unavailable.' });
      }

      let isCodeValid = verifyTotpCode(decryptedSecret, code);
      if (!isCodeValid && user.backup_codes) {
        const match = matchBackupCode(user.backup_codes, code);
        if (match.matched) {
          isCodeValid = true;
          // Burn the used backup code before clearing 2FA state.
          await db.updateUser(userId, { backup_codes: JSON.stringify(match.remaining) });
        }
      }

      if (!isCodeValid) {
        const attempts = await cache.incrementRateLimit(rateLimitKey, TWO_FACTOR_WINDOW_SECONDS);
        const remaining = MAX_2FA_ATTEMPTS - attempts;
        if (remaining <= 0) {
          return reply.status(429).send({
            error: 'Too many invalid 2FA confirmation attempts. Please try again later.',
          });
        }
        return reply.status(400).send({ error: `Invalid 2FA confirmation code. ${remaining} attempt(s) remaining.` });
      }

      await cache.del(rateLimitKey);

      await db.updateUser(userId, {
        totp_secret: null,
        totp_enabled: 0,
        backup_codes: null,
      });

      return reply.send({ success: true });
    },
  );

  // 7. Refresh Token
  app.post('/api/auth/refresh', async (request, reply) => {
    const parsed = RefreshTokenRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { refreshToken } = parsed.data;
    const tokenHash = hashRefreshToken(refreshToken);
    const newRefreshToken = generateRefreshToken();
    const newRefreshTokenHash = hashRefreshToken(newRefreshToken);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    // Pre-compute the rotated token pair so a concurrent request within the
    // grace window can be served the exact same pair from DB-backed state.
    let precomputedUser: Awaited<ReturnType<ITesseraDatabase['getUserById']>> = null;
    let graceRefreshTokenEnc: string | null = null;
    const existingSession = await db.getSessionByTokenHash(tokenHash);
    if (existingSession) {
      precomputedUser = await db.getUserById(existingSession.user_id);
      if (precomputedUser) {
        const accessToken = signAccessToken(
          precomputedUser.id,
          precomputedUser.email,
          existingSession.device_id,
          Number(precomputedUser.token_version ?? 0),
        );
        graceRefreshTokenEnc = encryptDatabaseSecret(
          JSON.stringify({
            accessToken,
            refreshToken: newRefreshToken,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          }),
        );
      }
    }

    const rotated = await db.rotateSession({
      presentedTokenHash: tokenHash,
      newRefreshTokenHash,
      newExpiresAt: expiresAt,
      graceRefreshTokenEnc,
    });

    if (rotated.status === 'grace') {
      if (rotated.graceRefreshTokenEnc) {
        try {
          const payload = JSON.parse(
            decryptDatabaseSecret(rotated.graceRefreshTokenEnc),
          ) as { accessToken?: unknown; refreshToken?: unknown; expiresIn?: unknown };
          if (
            typeof payload.accessToken === 'string' &&
            typeof payload.refreshToken === 'string' &&
            typeof payload.expiresIn === 'number'
          ) {
            return reply.send({
              accessToken: payload.accessToken,
              refreshToken: payload.refreshToken,
              expiresIn: payload.expiresIn,
            });
          }
        } catch (err) {
          console.error('[Refresh] Failed to decrypt grace payload:', (err as Error).message);
        }
      }
      return reply.status(409).send({
        error: 'Refresh token was just rotated; please retry with the active session token.',
      });
    }
    if (rotated.status === 'expired') {
      return reply.status(401).send({ error: 'Refresh token has expired. Please log in again.' });
    }
    if (rotated.status !== 'rotated') {
      return reply.status(401).send({ error: 'Invalid or revoked refresh token.' });
    }

    const user = precomputedUser ?? (await db.getUserById(rotated.userId));
    if (!user) {
      await db.deleteSessionByTokenHash(newRefreshTokenHash);
      return reply.status(401).send({ error: 'User not found.' });
    }

    const accessToken = signAccessToken(
      user.id,
      user.email,
      rotated.deviceId,
      Number(user.token_version ?? 0),
    );
    return reply.send({
      accessToken,
      refreshToken: newRefreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });
  });

  // 8. Logout
  app.post(
    '/api/auth/logout',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = LogoutRequestSchema.safeParse(request.body || {});
      const { refreshToken, allDevices } = parsed.success ? parsed.data : {};

      let userIdToRevoke: string | null = null;

      if (refreshToken) {
        const tokenHash = hashRefreshToken(refreshToken);
        const session = await db.getSessionByTokenHash(tokenHash);
        if (session) userIdToRevoke = session.user_id;
        await db.deleteSessionByTokenHash(tokenHash);
      }

      const authHeader = request.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const payload = verifyAccessToken(authHeader.slice(7).trim());
        if (payload) {
          userIdToRevoke = payload.sub;
          if (allDevices) {
            await db.deleteSessionsForUser(payload.sub);
          } else {
            await db.deleteSessionForDevice(payload.sub, payload.deviceId);
          }
        }
      }

      if (userIdToRevoke) {
        await db.incrementTokenVersion(userIdToRevoke);
      }

      return reply.send({ success: true });
    },
  );

  // 9. Current User Profile
  app.get(
    '/api/auth/me',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) {
        return reply.status(404).send({ error: 'User not found.' });
      }

      return reply.send({
        user: formatUserProfile(user),
      });
    },
  );

  // 10. Change Password / Re-wrap Master Key
  app.post(
    '/api/auth/password/change',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = ChangePasswordRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { oldAuthKeyHash, newAuthKeyHash, newWrappedMasterKey, newWrappedMasterKeyNonce } =
        parsed.data;
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);

      if (!user) {
        return reply.status(404).send({ error: 'User not found.' });
      }

      const isOldValid = verifyAuthKey(oldAuthKeyHash, user.auth_key_hash, user.auth_key_salt);
      if (!isOldValid) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      const { hashHex, saltHex } = hashAuthKey(newAuthKeyHash);

      await db.updateUser(user.id, {
        auth_key_hash: hashHex,
        auth_key_salt: saltHex,
        wrapped_master_key: newWrappedMasterKey,
        wrapped_master_key_nonce: newWrappedMasterKeyNonce,
      });

      // Revoke all sessions and bump token_version to invalidate access tokens.
      await db.incrementTokenVersion(user.id);
      await db.deleteSessionsForUser(user.id);

      return reply.send({ success: true });
    },
  );

  // 11. Set / Change / Clear Username (upgrades v1 accounts to opaque v2 KDF salt)
  app.post(
    '/api/auth/username',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = SetUsernameRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { username, authKeyHash, kdfUpgrade } = parsed.data;
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      if (username !== null) {
        const existingOwner = await db.getUserByUsername(username);
        if (existingOwner && existingOwner.id !== user.id) {
          return reply.status(409).send({ error: 'That username is already taken.' });
        }
        const isV2 = Number(user.kdf_version ?? 1) === 2 && Boolean(user.kdf_salt);
        if (!isV2 && !kdfUpgrade) {
          return reply.status(400).send({
            error: 'Security upgrade payload required to enable username login without leaking your email.',
          });
        }
      }

      const updates: Parameters<ITesseraDatabase['updateUser']>[1] = { username };
      if (kdfUpgrade) {
        const { hashHex, saltHex } = hashAuthKey(kdfUpgrade.newAuthKeyHash);
        updates.kdf_salt = kdfUpgrade.newKdfSalt;
        updates.kdf_version = 2;
        updates.auth_key_hash = hashHex;
        updates.auth_key_salt = saltHex;
        updates.wrapped_master_key = kdfUpgrade.newWrappedMasterKey;
        updates.wrapped_master_key_nonce = kdfUpgrade.newWrappedMasterKeyNonce;
      }

      try {
        await db.updateUser(user.id, updates);
      } catch (err: unknown) {
        if (isUniqueConstraintError(err)) {
          return reply.status(409).send({ error: 'That username is already taken.' });
        }
        throw err;
      }

      const updated = await db.getUserById(user.id);
      return reply.send({ success: true, user: updated ? formatUserProfile(updated) : null });
    },
  );

  // 11.5 Update or clear profile avatar (raster WebP/JPEG/PNG data URI only, no SVG/URLs)
  app.put(
    '/api/auth/avatar',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      const hits = await cache.incrementRateLimit(`rl:auth:avatar:${user.id}`, 60);
      if (hits > 20) {
        return reply.status(429).send({ error: 'Too many avatar updates. Please wait a minute.' });
      }

      const parsed = UpdateAvatarRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid avatar image payload.',
        });
      }

      await db.updateUser(user.id, { avatar_url: parsed.data.avatarUrl });
      const updated = await db.getUserById(user.id);
      return reply.send({ success: true, user: updated ? formatUserProfile(updated) : null });
    },
  );

  // 12. Change Primary Email (Step 1: Verify password & send OTP to new email)
  app.post(
    '/api/auth/email/change/send-otp',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = SendEmailChangeOtpRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { newEmail, authKeyHash } = parsed.data;
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }
      if (newEmail === user.email.toLowerCase()) {
        return reply.status(400).send({ error: 'New email must be different from your current email.' });
      }
      const existing = await db.getUserByEmail(newEmail);
      if (existing) {
        return reply.status(409).send({ error: 'An account with this email already exists.' });
      }

      const otpKey = `email-change:${userId}:${sha256Hex(newEmail)}`;
      const issued = await issueOtpForKey(otpKey, newEmail, 'email_change');
      if (!issued.ok) {
        return reply.status(issued.status).send({ error: issued.error });
      }

      return reply.send({
        success: true,
        message: 'Verification code sent to your new email.',
        expiresIn: OTP_TTL_SECONDS,
        ...(issued.devOtp ? { devOtp: issued.devOtp } : {}),
      });
    },
  );

  // 13. Change Primary Email (Step 2: Confirm OTP + apply v2 KDF upgrade if needed)
  app.post(
    '/api/auth/email/change',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = ChangeEmailRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }

      const { newEmail, otpCode, authKeyHash, kdfUpgrade } = parsed.data;
      const { userId, deviceId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      const isV2 = Number(user.kdf_version ?? 1) === 2 && Boolean(user.kdf_salt);
      if (!isV2 && !kdfUpgrade) {
        return reply.status(400).send({
          error: 'Security upgrade payload required when changing email on legacy accounts.',
        });
      }

      const existing = await db.getUserByEmail(newEmail);
      if (existing && existing.id !== user.id) {
        return reply.status(409).send({ error: 'An account with this email already exists.' });
      }

      const otpKey = `email-change:${userId}:${sha256Hex(newEmail)}`;
      const check = await checkOtpForKey(otpKey, otpCode, true);
      if (!check.ok) {
        return reply.status(check.status).send({ error: check.error });
      }

      const updates: Parameters<ITesseraDatabase['updateUser']>[1] = { email: newEmail };
      if (kdfUpgrade) {
        const { hashHex, saltHex } = hashAuthKey(kdfUpgrade.newAuthKeyHash);
        updates.kdf_salt = kdfUpgrade.newKdfSalt;
        updates.kdf_version = 2;
        updates.auth_key_hash = hashHex;
        updates.auth_key_salt = saltHex;
        updates.wrapped_master_key = kdfUpgrade.newWrappedMasterKey;
        updates.wrapped_master_key_nonce = kdfUpgrade.newWrappedMasterKeyNonce;
      }

      try {
        await db.updateUser(user.id, updates);
      } catch (err: unknown) {
        if (isUniqueConstraintError(err)) {
          return reply.status(409).send({ error: 'An account with this email already exists.' });
        }
        throw err;
      }

      // Bump token_version, clear old sessions, and issue a fresh token pair for this device.
      const nextTokenVersion = await db.incrementTokenVersion(user.id);
      await db.deleteSessionsForUser(user.id);

      const updated = await db.getUserById(user.id);
      const accessToken = signAccessToken(user.id, newEmail, deviceId, nextTokenVersion);
      const refreshToken = generateRefreshToken();
      await db.createSession({
        id: crypto.randomUUID(),
        userId: user.id,
        deviceId,
        refreshTokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });

      return reply.send({
        success: true,
        accessToken,
        refreshToken,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: updated ? formatUserProfile(updated) : null,
      });
    },
  );

  // 14. Backup Recovery Email (send OTP, verify, remove)
  app.post(
    '/api/auth/recovery/email/send-otp',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = SendRecoveryEmailOtpRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const { authKeyHash, recoveryEmail } = parsed.data;
      const { userId } = request.authContext!;
      const ipAttempts = await cache.incrementRateLimit(`rl:rec-email-otp:ip:${request.ip}`, 3600);
      if (ipAttempts > 20) {
        reply.header('Retry-After', '3600');
        return reply.status(429).send({ error: 'Too many verification code requests. Please try again later.' });
      }
      const userAttempts = await cache.incrementRateLimit(`rl:rec-email-otp:user:${userId}`, 3600);
      if (userAttempts > 5) {
        reply.header('Retry-After', '3600');
        return reply.status(429).send({ error: 'Too many recovery email requests. Please try again later.' });
      }
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });
      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      if (recoveryEmail === user.email.toLowerCase()) {
        return reply.status(400).send({
          error: 'Backup recovery email must be different from your primary email.',
        });
      }

      const otpKey = `recovery-email:${userId}:${sha256Hex(recoveryEmail)}`;
      const issued = await issueOtpForKey(otpKey, recoveryEmail, 'recovery_email');
      if (!issued.ok) {
        return reply.status(issued.status).send({ error: issued.error });
      }

      return reply.send({
        success: true,
        message: 'Verification code sent to your backup email.',
        expiresIn: OTP_TTL_SECONDS,
        ...(issued.devOtp ? { devOtp: issued.devOtp } : {}),
      });
    },
  );

  app.post(
    '/api/auth/recovery/email/verify',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = VerifyRecoveryEmailRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const { authKeyHash, recoveryEmail, otpCode } = parsed.data;
      const { userId } = request.authContext!;
      const verifyAttempts = await cache.incrementRateLimit(`rl:rec-email-verify:user:${userId}`, RECOVERY_WINDOW_SECONDS);
      if (verifyAttempts > 10) {
        reply.header('Retry-After', String(RECOVERY_WINDOW_SECONDS));
        return reply.status(429).send({ error: 'Too many verification attempts. Please try again later.' });
      }
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });
      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }
      if (recoveryEmail === user.email.toLowerCase()) {
        return reply.status(400).send({
          error: 'Backup recovery email must be different from your primary email.',
        });
      }
      const otpKey = `recovery-email:${userId}:${sha256Hex(recoveryEmail)}`;
      const check = await checkOtpForKey(otpKey, otpCode, true);
      if (!check.ok) {
        return reply.status(check.status).send({ error: check.error });
      }

      await db.updateUser(userId, {
        recovery_email: recoveryEmail,
        recovery_email_verified: 1,
        recovery_updated_at: new Date().toISOString(),
      });
      const updated = await db.getUserById(userId);
      return reply.send({ success: true, user: updated ? formatUserProfile(updated) : null });
    },
  );

  app.delete(
    '/api/auth/recovery/email',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = RemoveRecoveryEmailRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });
      if (!verifyAuthKey(parsed.data.authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }
      await db.updateUser(userId, {
        recovery_email: null,
        recovery_email_verified: 0,
        recovery_updated_at: new Date().toISOString(),
      });
      const updated = await db.getUserById(userId);
      return reply.send({ success: true, user: updated ? formatUserProfile(updated) : null });
    },
  );

  // 15. Store or Rotate Account Recovery Key Envelope
  app.post(
    '/api/auth/recovery/key',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = SetRecoveryKeyRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const { authKeyHash, recoveryWrappedMasterKey, recoveryWrappedMasterKeyNonce, recoveryKeyHash } =
        parsed.data;
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      await db.updateUser(userId, {
        recovery_wrapped_master_key: recoveryWrappedMasterKey,
        recovery_wrapped_master_key_nonce: recoveryWrappedMasterKeyNonce,
        recovery_key_hash: sha256Hex(recoveryKeyHash.toLowerCase()),
        recovery_updated_at: new Date().toISOString(),
      });
      const updated = await db.getUserById(userId);
      return reply.send({ success: true, user: updated ? formatUserProfile(updated) : null });
    },
  );

  // 16. Forgot Password / Lossless Recovery (Step 1: Send OTP to primary or verified backup email)
  app.post('/api/auth/recovery/start', async (request, reply) => {
    const parsed = RecoverStartRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const ipHits = await cache.incrementRateLimit(
      `rl:recovery:ip:${request.ip}`,
      RECOVERY_WINDOW_SECONDS,
    );
    if (ipHits > MAX_RECOVERY_IP_ATTEMPTS) {
      return reply.status(429).send({ error: 'Too many recovery attempts. Please try again later.' });
    }

    const email = parsed.data.email.toLowerCase().trim();
    const user = (await db.getUserByEmail(email)) || (await db.getUserByRecoveryEmail(email));

    let devOtp: string | undefined;
    if (user) {
      const otpKey = `account-recovery:${sha256Hex(email)}`;
      const issued = await issueOtpForKey(otpKey, email, 'account_recovery');
      if (!issued.ok && issued.status === 429) {
        return reply.status(429).send({ error: issued.error });
      }
      if (issued.ok) {
        devOtp = issued.devOtp;
      }
    }

    // Anti-enumeration generic response regardless of whether email matched an account.
    return reply.send({
      success: true,
      message: 'If an account matches that email, a 6-digit recovery code has been sent.',
      expiresIn: OTP_TTL_SECONDS,
      ...(devOtp ? { devOtp } : {}),
    });
  });

  // 17. Forgot Password / Lossless Recovery (Step 2: Fetch wrapped Master Key with OTP + Recovery Key)
  app.post('/api/auth/recovery/envelope', async (request, reply) => {
    const parsed = RecoverFetchEnvelopeRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const ipHits = await cache.incrementRateLimit(
      `rl:recovery:ip:${request.ip}`,
      RECOVERY_WINDOW_SECONDS,
    );
    if (ipHits > MAX_RECOVERY_IP_ATTEMPTS) {
      return reply.status(429).send({ error: 'Too many recovery attempts. Please try again later.' });
    }

    const { email, otpCode, recoveryKeyHash } = parsed.data;
    const otpKey = `account-recovery:${sha256Hex(email)}`;
    const check = await checkOtpForKey(otpKey, otpCode, false);
    if (!check.ok) {
      return reply.status(check.status).send({ error: check.error });
    }

    const user = (await db.getUserByEmail(email)) || (await db.getUserByRecoveryEmail(email));
    if (
      !user ||
      !user.recovery_wrapped_master_key ||
      !user.recovery_wrapped_master_key_nonce ||
      !user.recovery_key_hash
    ) {
      return reply.status(400).send({
        error: 'Account recovery key is not configured for this account or the key is invalid.',
      });
    }

    const presentedDigest = sha256Hex(recoveryKeyHash.toLowerCase());
    if (!timingSafeHexEqual(presentedDigest, user.recovery_key_hash)) {
      return reply.status(401).send({ error: 'Invalid Account Recovery Key.' });
    }

    return reply.send({
      recoveryWrappedMasterKey: user.recovery_wrapped_master_key,
      recoveryWrappedMasterKeyNonce: user.recovery_wrapped_master_key_nonce,
      kdfVersion: Number(user.kdf_version ?? 1) === 2 ? 2 : 1,
      kdfSalt: Number(user.kdf_version ?? 1) === 2 && user.kdf_salt ? user.kdf_salt : user.email,
    });
  });

  // 18. Forgot Password / Lossless Recovery (Step 3: Burn OTP & set new password wrap)
  app.post('/api/auth/recovery/complete', async (request, reply) => {
    const ipAttempts = await cache.incrementRateLimit(
      `rl:recovery-complete:ip:${request.ip}`,
      RECOVERY_WINDOW_SECONDS,
    );
    if (ipAttempts > MAX_RECOVERY_IP_ATTEMPTS) {
      reply.header('Retry-After', String(RECOVERY_WINDOW_SECONDS));
      return reply.status(429).send({ error: 'Too many recovery attempts. Please try again later.' });
    }

    const parsed = RecoverCompleteRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const {
      email,
      otpCode,
      recoveryKeyHash,
      newKdfSalt,
      newKdfVersion,
      newAuthKeyHash,
      newWrappedMasterKey,
      newWrappedMasterKeyNonce,
    } = parsed.data;
    const otpKey = `account-recovery:${sha256Hex(email)}`;
    const check = await checkOtpForKey(otpKey, otpCode, false);
    if (!check.ok) {
      return reply.status(check.status).send({ error: check.error });
    }

    const user = (await db.getUserByEmail(email)) || (await db.getUserByRecoveryEmail(email));
    if (!user || !user.recovery_key_hash) {
      return reply.status(400).send({ error: 'Invalid recovery request.' });
    }

    const presentedDigest = sha256Hex(recoveryKeyHash.toLowerCase());
    if (!timingSafeHexEqual(presentedDigest, user.recovery_key_hash)) {
      return reply.status(401).send({ error: 'Invalid Account Recovery Key.' });
    }

    // Consume OTP atomically and verify it wasn't already burned by a concurrent request.
    const burn = await checkOtpForKey(otpKey, otpCode, true);
    if (!burn.ok) {
      return reply.status(burn.status).send({ error: burn.error });
    }
    const { hashHex, saltHex } = hashAuthKey(newAuthKeyHash);
    await db.updateUser(user.id, {
      auth_key_hash: hashHex,
      auth_key_salt: saltHex,
      wrapped_master_key: newWrappedMasterKey,
      wrapped_master_key_nonce: newWrappedMasterKeyNonce,
      ...(newKdfSalt && newKdfVersion === 2
        ? { kdf_salt: newKdfSalt, kdf_version: 2 }
        : {}),
    });

    await db.incrementTokenVersion(user.id);
    await db.deleteSessionsForUser(user.id);

    return reply.send({ success: true });
  });

  // 19. Destructive Account Vault Reset (when both password & Recovery Key are lost)
  app.post('/api/auth/recovery/reset-vault', async (request, reply) => {
    const ipAttempts = await cache.incrementRateLimit(
      `rl:recovery-reset:ip:${request.ip}`,
      RECOVERY_WINDOW_SECONDS,
    );
    if (ipAttempts > 10) {
      reply.header('Retry-After', String(RECOVERY_WINDOW_SECONDS));
      return reply.status(429).send({ error: 'Too many vault reset attempts. Please try again later.' });
    }

    const parsed = ResetAccountVaultRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const {
      email,
      otpCode,
      totpCode,
      newKdfSalt,
      newKdfVersion,
      newAuthKeyHash,
      newWrappedMasterKey,
      newWrappedMasterKeyNonce,
    } = parsed.data;
    const otpKey = `account-recovery:${sha256Hex(email)}`;
    const check = await checkOtpForKey(otpKey, otpCode, false);
    if (!check.ok) {
      return reply.status(check.status).send({ error: check.error });
    }

    const user = (await db.getUserByEmail(email)) || (await db.getUserByRecoveryEmail(email));
    if (!user) {
      return reply.status(404).send({ error: 'No account found for that email.' });
    }

    if (Boolean(user.totp_enabled) && user.totp_secret) {
      const twoFaAttempts = await cache.incrementRateLimit(
        `rl:reset-2fa:${user.id}`,
        TWO_FACTOR_WINDOW_SECONDS,
      );
      if (twoFaAttempts > MAX_2FA_ATTEMPTS) {
        reply.header('Retry-After', String(TWO_FACTOR_WINDOW_SECONDS));
        return reply.status(429).send({ error: 'Too many 2FA attempts. Please try again later.' });
      }
      if (!totpCode) {
        return reply.status(400).send({ error: '2FA verification code is required to reset your vault.' });
      }
      let decryptedSecret: string;
      try {
        decryptedSecret = decryptDatabaseSecret(user.totp_secret);
      } catch {
        return reply.status(500).send({ error: 'Unable to verify 2FA configuration.' });
      }
      let isValid2FA = verifyTotpCode(decryptedSecret, totpCode);
      if (!isValid2FA && user.backup_codes) {
        isValid2FA = matchBackupCode(user.backup_codes, totpCode).matched;
      }
      if (!isValid2FA) {
        return reply.status(401).send({ error: 'Invalid 2FA verification code.' });
      }
    }

    const burn = await checkOtpForKey(otpKey, otpCode, true);
    if (!burn.ok) {
      return reply.status(burn.status).send({ error: burn.error });
    }

    await db.resetUserVault(user.id);
    await cache.invalidateSyncLatestSeq(user.id);
    const { hashHex, saltHex } = hashAuthKey(newAuthKeyHash);
    await db.updateUser(user.id, {
      auth_key_hash: hashHex,
      auth_key_salt: saltHex,
      wrapped_master_key: newWrappedMasterKey,
      wrapped_master_key_nonce: newWrappedMasterKeyNonce,
      kdf_salt: newKdfSalt ?? null,
      kdf_version: newKdfVersion === 2 && newKdfSalt ? 2 : 1,
      recovery_wrapped_master_key: null,
      recovery_wrapped_master_key_nonce: null,
      recovery_key_hash: null,
      recovery_updated_at: new Date().toISOString(),
    });
    await db.incrementTokenVersion(user.id);

    return reply.send({ success: true });
  });

  // 20. Permanently Delete Account
  app.delete(
    '/api/auth/account',
    { preHandler: [requireAuth] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = DeleteAccountRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const { authKeyHash, totpCode } = parsed.data;
      const { userId } = request.authContext!;
      const user = await db.getUserById(userId);
      if (!user) return reply.status(404).send({ error: 'User not found.' });

      const deleteAttempts = await cache.incrementRateLimit(
        `rl:delete-account:${userId}`,
        TWO_FACTOR_WINDOW_SECONDS,
      );
      if (deleteAttempts > MAX_2FA_ATTEMPTS) {
        reply.header('Retry-After', String(TWO_FACTOR_WINDOW_SECONDS));
        return reply.status(429).send({ error: 'Too many account deletion attempts. Please try again later.' });
      }

      if (!verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt)) {
        return reply.status(401).send({ error: 'Current password is incorrect.' });
      }

      if (Boolean(user.totp_enabled) && user.totp_secret) {
        if (!totpCode) {
          return reply.status(400).send({ error: '2FA verification code is required to delete your account.' });
        }
        let decryptedSecret: string;
        try {
          decryptedSecret = decryptDatabaseSecret(user.totp_secret);
        } catch {
          return reply.status(500).send({ error: 'Unable to verify 2FA configuration.' });
        }
        let isValid2FA = verifyTotpCode(decryptedSecret, totpCode);
        if (!isValid2FA && user.backup_codes) {
          isValid2FA = matchBackupCode(user.backup_codes, totpCode).matched;
        }
        if (!isValid2FA) {
          return reply.status(401).send({ error: 'Invalid 2FA verification code.' });
        }
      }

      await db.incrementTokenVersion(user.id);
      await db.deleteUser(user.id);
      await cache.invalidateSyncLatestSeq(user.id);
      return reply.send({ success: true });
    },
  );
};
