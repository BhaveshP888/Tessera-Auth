import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import {
  RegisterRequestSchema,
  SendOtpRequestSchema,
  LoginRequestSchema,
  Verify2FARequestSchema,
  Enable2FARequestSchema,
  Disable2FARequestSchema,
  RefreshTokenRequestSchema,
  ChangePasswordRequestSchema,
  LogoutRequestSchema,
} from '@tessera/schemas';
import {
  generateTotpSecret,
  generateTotpUri,
  verifyTotpCode,
  generateBackupCodes,
} from '@tessera/core';
import type { ITesseraDatabase } from '../db/types.js';
import type { ICacheStore } from '../cache/redis.js';
import {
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

interface CachedOtpRecord {
  otpCodeHash: string;
  attempts: number;
  expiresAt: string;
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
          { otpCodeHash, attempts: 0, expiresAt, lastSentAt: nowIso } satisfies CachedOtpRecord,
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
    } = parsed.data;

    // Check existing email
    const existing = await db.getUserByEmail(email);
    if (existing) {
      return reply.status(409).send({ error: 'An account with this email already exists.' });
    }

    // Verify Email OTP
    const emailKey = sha256Hex(email.toLowerCase().trim());
    const cachedOtp = cache.isRemote
      ? await cache.getJson<CachedOtpRecord>(`otp:${emailKey}`)
      : null;

    if (cache.isRemote) {
      if (!cachedOtp) {
        return reply.status(400).send({
          error: 'No verification code found. Please request a verification code first.',
        });
      }
      if (new Date(cachedOtp.expiresAt) < new Date()) {
        await cache.del(`otp:${emailKey}`);
        return reply.status(400).send({
          error: 'Verification code has expired. Please request a new code.',
        });
      }
      if (cachedOtp.attempts >= MAX_OTP_ATTEMPTS) {
        await cache.del(`otp:${emailKey}`);
        return reply.status(429).send({
          error: 'Too many incorrect attempts. This code has been invalidated. Please request a new code.',
        });
      }

      const inputHash = hashOtpCode(otpCode);
      const isMatch = timingSafeHexEqual(inputHash, cachedOtp.otpCodeHash);
      if (!isMatch) {
        const nextAttempts = cachedOtp.attempts + 1;
        const remainingTtl = Math.max(
          1,
          Math.floor((new Date(cachedOtp.expiresAt).getTime() - Date.now()) / 1000),
        );
        await cache.setJson(
          `otp:${emailKey}`,
          { ...cachedOtp, attempts: nextAttempts } satisfies CachedOtpRecord,
          remainingTtl,
        );
        const remaining = MAX_OTP_ATTEMPTS - nextAttempts;
        return reply.status(400).send({
          error:
            remaining > 0
              ? `Invalid verification code. ${remaining} attempts remaining.`
              : 'Too many incorrect attempts. Please request a new code.',
        });
      }
      await cache.del(`otp:${emailKey}`);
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
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        totpEnabled: Boolean(user.totp_enabled),
        createdAt: user.created_at,
      },
      wrappedMasterKey: user.wrapped_master_key,
      wrappedMasterKeyNonce: user.wrapped_master_key_nonce,
    });
  });

  // 2. Login
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = LoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }

    const { email, authKeyHash, deviceId, deviceName } = parsed.data;
    const normalizedEmail = email.trim().toLowerCase();
    const emailLimitKey = `rl:login:email:${sha256Hex(normalizedEmail)}`;

    const ipHits = await cache.incrementRateLimit(`rl:login:ip:${request.ip}`, LOGIN_LOCKOUT_SECONDS);
    if (ipHits > 20) {
      reply.header('Retry-After', String(LOGIN_LOCKOUT_SECONDS));
      return reply.status(429).send({
        error: 'Too many login attempts from this IP. Please try again later.',
      });
    }

    const priorEmailFailures = (await cache.getJson<number>(emailLimitKey)) ?? 0;
    if (priorEmailFailures >= MAX_LOGIN_ATTEMPTS) {
      reply.header('Retry-After', String(LOGIN_LOCKOUT_SECONDS));
      return reply.status(429).send({
        error: 'Too many failed login attempts. Please wait 15 minute(s) before trying again.',
      });
    }

    const user = await db.getUserByEmail(email);
    if (!user) {
      await cache.incrementRateLimit(emailLimitKey, LOGIN_LOCKOUT_SECONDS);
      return reply.status(401).send({ error: 'Invalid email or password.' });
    }

    const isValid = verifyAuthKey(authKeyHash, user.auth_key_hash, user.auth_key_salt);
    if (!isValid) {
      await cache.incrementRateLimit(emailLimitKey, LOGIN_LOCKOUT_SECONDS);
      return reply.status(401).send({ error: 'Invalid email or password.' });
    }

    // Clear failed login attempts on success (skip Redis DEL when none recorded)
    if (priorEmailFailures > 0) {
      await cache.del(emailLimitKey);
    }

    // Check if 2FA is required
    if (user.totp_enabled === 1 && user.totp_secret) {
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
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        totpEnabled: false,
        createdAt: user.created_at,
      },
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
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        totpEnabled: true,
        createdAt: user.created_at,
      },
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

      const { secret, code, backupCodes } = parsed.data;
      const { userId } = request.authContext!;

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
            expiresIn: 900,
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
      expiresIn: 900,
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
        user: {
          id: user.id,
          email: user.email,
          totpEnabled: Boolean(user.totp_enabled),
          createdAt: user.created_at,
        },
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
};
