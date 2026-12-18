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
import { hashAuthKey, verifyAuthKey } from './hash.js';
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

interface CachedOtpRecord {
  otpCodeHash: string;
  attempts: number;
  expiresAt: string;
  lastSentAt: string;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export const registerAuthRoutes = (
  app: FastifyInstance,
  db: ITesseraDatabase,
  cache: ICacheStore,
): void => {
  // Authentication middleware helper
  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Authorization header missing or invalid' });
    }

    const token = authHeader.slice(7).trim();
    const payload = verifyAccessToken(token);
    if (!payload) {
      return reply.status(401).send({ error: 'Access token is invalid or expired' });
    }

    request.authContext = {
      userId: payload.sub,
      email: payload.email,
      deviceId: payload.deviceId,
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

      const ipHits = await cache.incrementRateLimit(`rl:otp:ip:${request.ip}`, 15 * 60);
      if (ipHits > 10) {
        reply.header('Retry-After', '900');
        return reply.status(429).send({
          error: 'Too many verification code requests from this IP. Please try again later.',
        });
      }

      // Check existing email
      const existing = await db.getUserByEmail(email);
      if (existing) {
        return reply.status(409).send({ error: 'An account with this email already exists.' });
      }

      const dailyHits = await cache.incrementRateLimit(`rl:otp:day:${emailKey}`, 24 * 60 * 60);
      if (dailyHits > 5) {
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
      const otpCodeHash = sha256Hex(code);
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
        error: `Authentication service error: ${message}`,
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
      if (cachedOtp.attempts >= 5) {
        await cache.del(`otp:${emailKey}`);
        return reply.status(429).send({
          error: 'Too many incorrect attempts. This code has been invalidated. Please request a new code.',
        });
      }

      const inputHash = sha256Hex(otpCode.trim());
      const isMatch = crypto.timingSafeEqual(
        Buffer.from(inputHash, 'hex'),
        Buffer.from(cachedOtp.otpCodeHash, 'hex'),
      );
      if (!isMatch) {
        const nextAttempts = cachedOtp.attempts + 1;
        await cache.setJson(
          `otp:${emailKey}`,
          { ...cachedOtp, attempts: nextAttempts } satisfies CachedOtpRecord,
          OTP_TTL_SECONDS,
        );
        const remaining = 5 - nextAttempts;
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

      if (otpRecord.attempts >= 5) {
        await db.deleteEmailOtp(email);
        return reply.status(429).send({
          error: 'Too many incorrect attempts. This code has been invalidated. Please request a new code.',
        });
      }

      const inputHash = sha256Hex(otpCode.trim());
      const isMatch = crypto.timingSafeEqual(
        Buffer.from(inputHash, 'hex'),
        Buffer.from(otpRecord.otp_code_hash, 'hex'),
      );

      if (!isMatch) {
        const attempts = await db.incrementOtpAttempts(email);
        const remaining = 5 - attempts;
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

    // Hash authKeyHash using Argon2id
    const { hashHex, saltHex } = hashAuthKey(authKeyHash);
    const userId = crypto.randomUUID();

    const user = await db.createUser({
      id: userId,
      email,
      authKeyHash: hashHex,
      authKeySalt: saltHex,
      wrappedMasterKey,
      wrappedMasterKeyNonce,
    });

    // Register initial device
    await db.upsertDevice({
      id: deviceId,
      userId: user.id,
      name: deviceName || 'Primary Device',
    });

    // Issue tokens
    const accessToken = signAccessToken(user.id, user.email, deviceId);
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

    // Clear failed login attempts on success
    await cache.del(emailLimitKey);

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
    const accessToken = signAccessToken(user.id, user.email, deviceId);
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

    const { challengeToken, code, deviceId } = parsed.data;

    const challenge = verify2FAChallengeToken(challengeToken);
    if (!challenge) {
      return reply.status(401).send({ error: '2FA session has expired. Please log in again.' });
    }

    const twoFactorKey = `rl:2fa:${challenge.sub}`;
    const currentAttempts = (await cache.getJson<number>(twoFactorKey)) ?? 0;
    if (currentAttempts >= MAX_2FA_ATTEMPTS) {
      await cache.del(twoFactorKey);
      return reply.status(429).send({ error: 'Too many invalid 2FA verification attempts. Please log in again.' });
    }

    const user = await db.getUserById(challenge.sub);
    if (!user || !user.totp_secret) {
      return reply.status(401).send({ error: 'User account not found.' });
    }

    const decryptedTotpSecret = decryptDatabaseSecret(user.totp_secret);
    let isCodeValid = verifyTotpCode(decryptedTotpSecret, code);

    // If TOTP failed, check backup codes
    if (!isCodeValid && user.backup_codes) {
      try {
        const storedHashedCodes = JSON.parse(user.backup_codes) as string[];
        const inputHashed = crypto.createHash('sha256').update(code.toLowerCase()).digest('hex');
        const codeIndex = storedHashedCodes.indexOf(inputHashed);

        if (codeIndex !== -1) {
          isCodeValid = true;
          // Burn the used backup code
          storedHashedCodes.splice(codeIndex, 1);
          await db.updateUser(user.id, { backup_codes: JSON.stringify(storedHashedCodes) });
        }
      } catch {}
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
    const accessToken = signAccessToken(user.id, user.email, deviceId);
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
      const hashedBackupCodes = backupCodes.map((c) =>
        crypto.createHash('sha256').update(c.toLowerCase().trim()).digest('hex'),
      );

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
      const user = await db.getUserById(userId);

      if (!user || !user.totp_secret) {
        return reply.status(400).send({ error: '2FA is not enabled on this account.' });
      }

      const decryptedSecret = decryptDatabaseSecret(user.totp_secret);
      let isCodeValid = verifyTotpCode(decryptedSecret, code);
      if (!isCodeValid && user.backup_codes) {
        try {
          const storedHashedCodes = JSON.parse(user.backup_codes) as string[];
          const inputHashed = crypto.createHash('sha256').update(code.toLowerCase()).digest('hex');
          if (storedHashedCodes.includes(inputHashed)) {
            isCodeValid = true;
          }
        } catch {}
      }

      if (!isCodeValid) {
        return reply.status(400).send({ error: 'Invalid 2FA confirmation code.' });
      }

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

    const rotated = await db.rotateSession({
      presentedTokenHash: tokenHash,
      newRefreshTokenHash,
      newExpiresAt: expiresAt,
    });

    if (rotated.status === 'expired') {
      return reply.status(401).send({ error: 'Refresh token has expired. Please log in again.' });
    }
    if (rotated.status !== 'rotated') {
      return reply.status(401).send({ error: 'Invalid or revoked refresh token.' });
    }

    const user = await db.getUserById(rotated.userId);
    if (!user) {
      await db.deleteSessionByTokenHash(newRefreshTokenHash);
      return reply.status(401).send({ error: 'User not found.' });
    }

    const accessToken = signAccessToken(user.id, user.email, rotated.deviceId);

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

      if (refreshToken) {
        await db.deleteSessionByTokenHash(hashRefreshToken(refreshToken));
      }

      const authHeader = request.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const payload = verifyAccessToken(authHeader.slice(7).trim());
        if (payload) {
          if (allDevices) {
            await db.deleteSessionsForUser(payload.sub);
          } else {
            await db.deleteSessionForDevice(payload.sub, payload.deviceId);
          }
        }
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
        return reply.status(404).send({ error: 'User not found' });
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
        return reply.status(404).send({ error: 'User not found' });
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

      // Revoke all sessions to enforce re-login with new password
      await db.deleteSessionsForUser(user.id);

      return reply.send({ success: true });
    },
  );
};
