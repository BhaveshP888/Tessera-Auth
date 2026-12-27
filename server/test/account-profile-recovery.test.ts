import { describe, expect, it } from 'bun:test';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import {
  buildAuthKdfSaltString,
  deriveAuthAndEncryptionKeys,
  deriveAuthAndEncryptionKeysWithSalt,
  deriveAccountRecoveryKeys,
  generateAccountRecoveryKey,
  generateMasterKey,
  generateOpaqueKdfSalt,
  unwrapMasterKey,
  unwrapMasterKeyWithRecoveryKey,
  wrapMasterKey,
  wrapMasterKeyWithRecoveryKey,
} from '@tessera/core';

describe('Account Profile (Username, Email Change) & Zero-Knowledge Recovery', () => {
  it('supports v1->v2 upgrade on username setup, private username login, email change, recovery key, and delete account', async () => {
    const db = new TesseraDatabase(':memory:');
    const app = await buildServer({ db, cache: new MemoryCacheStore() });

    const originalEmail = 'alice@example.com';
    const newEmail = 'alice.new@example.com';
    const backupEmail = 'alice.backup@example.org';
    const password = 'StrongMasterPassword123!';
    const resetPassword = 'BrandNewRecoveredPassword456!';

    const masterKey = generateMasterKey();
    const v1Keys = deriveAuthAndEncryptionKeys(originalEmail, password, 5_000);
    const v1Wrap = wrapMasterKey(masterKey, v1Keys.encKey);

    // 1. Register legacy v1 account
    const otpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register/send-otp',
      payload: { email: originalEmail },
    });
    expect(otpRes.statusCode).toBe(200);
    const regOtp = JSON.parse(otpRes.body).devOtp as string;

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: originalEmail,
        authKeyHash: v1Keys.authKeyHash,
        wrappedMasterKey: v1Wrap.wrappedMasterKey,
        wrappedMasterKeyNonce: v1Wrap.wrappedMasterKeyNonce,
        deviceId: 'dev-1',
        deviceName: 'Test Browser',
        otpCode: regOtp,
      },
    });
    expect(regRes.statusCode).toBe(201);
    const regBody = JSON.parse(regRes.body);
    let accessToken = regBody.accessToken as string;

    // 2. Reject setting username on v1 without opaque v2 KDF upgrade
    const missingUpgradeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/username',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { username: 'alice', authKeyHash: v1Keys.authKeyHash },
    });
    expect(missingUpgradeRes.statusCode).toBe(400);

    // 3. Set username with opaque v2 KDF salt upgrade
    const v2Salt = generateOpaqueKdfSalt();
    const v2Keys = deriveAuthAndEncryptionKeysWithSalt(
      buildAuthKdfSaltString(v2Salt, 2),
      password,
      5_000,
    );
    const v2Wrap = wrapMasterKey(masterKey, v2Keys.encKey);

    const setUserRes = await app.inject({
      method: 'POST',
      url: '/api/auth/username',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: {
        username: 'alice',
        authKeyHash: v1Keys.authKeyHash,
        kdfUpgrade: {
          newKdfSalt: v2Salt,
          newKdfVersion: 2,
          newAuthKeyHash: v2Keys.authKeyHash,
          newWrappedMasterKey: v2Wrap.wrappedMasterKey,
          newWrappedMasterKeyNonce: v2Wrap.wrappedMasterKeyNonce,
        },
      },
    });
    expect(setUserRes.statusCode).toBe(200);
    expect(JSON.parse(setUserRes.body).user.username).toBe('alice');
    expect(JSON.parse(setUserRes.body).user.kdfVersion).toBe(2);

    // 4. Lookup login params by username NEVER leaks email
    const paramsRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login/params',
      payload: { identifier: 'alice' },
    });
    expect(paramsRes.statusCode).toBe(200);
    const paramsBody = JSON.parse(paramsRes.body);
    expect(paramsBody.kdfVersion).toBe(2);
    expect(paramsBody.kdfSalt).toBe(v2Salt);
    expect(paramsRes.body).not.toContain(originalEmail);

    // Anti-enumeration: unknown identifier returns deterministic fake v2 salt
    const fake1 = await app.inject({
      method: 'POST',
      url: '/api/auth/login/params',
      payload: { identifier: 'nobody-exists' },
    });
    const fake2 = await app.inject({
      method: 'POST',
      url: '/api/auth/login/params',
      payload: { identifier: 'nobody-exists' },
    });
    expect(JSON.parse(fake1.body)).toEqual(JSON.parse(fake2.body));
    expect(JSON.parse(fake1.body).kdfVersion).toBe(2);

    // 5. Log in using username (no email needed!)
    const loginUserRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        identifier: 'alice',
        authKeyHash: v2Keys.authKeyHash,
        deviceId: 'dev-2',
      },
    });
    expect(loginUserRes.statusCode).toBe(200);
    const loginUserBody = JSON.parse(loginUserRes.body);
    accessToken = loginUserBody.accessToken;
    const unwrappedByUser = unwrapMasterKey(
      loginUserBody.wrappedMasterKey,
      loginUserBody.wrappedMasterKeyNonce,
      v2Keys.encKey,
    );
    expect(unwrappedByUser.masterKey).toEqual(masterKey);

    // 6. Change primary email (password check + OTP to newEmail)
    const badPwdEmailRes = await app.inject({
      method: 'POST',
      url: '/api/auth/email/change/send-otp',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { newEmail, authKeyHash: v1Keys.authKeyHash },
    });
    expect(badPwdEmailRes.statusCode).toBe(401);

    const emailOtpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/email/change/send-otp',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { newEmail, authKeyHash: v2Keys.authKeyHash },
    });
    expect(emailOtpRes.statusCode).toBe(200);
    const emailChangeOtp = JSON.parse(emailOtpRes.body).devOtp as string;

    const changeEmailRes = await app.inject({
      method: 'POST',
      url: '/api/auth/email/change',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { newEmail, otpCode: emailChangeOtp, authKeyHash: v2Keys.authKeyHash },
    });
    expect(changeEmailRes.statusCode).toBe(200);
    const changeEmailBody = JSON.parse(changeEmailRes.body);
    expect(changeEmailBody.user.email).toBe(newEmail);
    accessToken = changeEmailBody.accessToken;

    // 7. Configure Backup Recovery Email & Account Recovery Key
    const recEmailOtpRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/email/send-otp',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { authKeyHash: v2Keys.authKeyHash, recoveryEmail: backupEmail },
    });
    expect(recEmailOtpRes.statusCode).toBe(200);
    const recEmailOtp = JSON.parse(recEmailOtpRes.body).devOtp as string;

    const verifyRecEmailRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/email/verify',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: { authKeyHash: v2Keys.authKeyHash, recoveryEmail: backupEmail, otpCode: recEmailOtp },
    });
    expect(verifyRecEmailRes.statusCode).toBe(200);
    expect(JSON.parse(verifyRecEmailRes.body).user.recoveryEmail).toBe(backupEmail);
    expect(JSON.parse(verifyRecEmailRes.body).user.recoveryEmailVerified).toBe(true);

    const recoveryKey = generateAccountRecoveryKey();
    const recEnvelope = wrapMasterKeyWithRecoveryKey(masterKey, recoveryKey);
    const setRecKeyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/key',
      headers: { Authorization: `Bearer ${accessToken}` },
      payload: {
        authKeyHash: v2Keys.authKeyHash,
        ...recEnvelope,
      },
    });
    expect(setRecKeyRes.statusCode).toBe(200);
    expect(JSON.parse(setRecKeyRes.body).user.hasRecoveryKey).toBe(true);

    // 8. Lossless password recovery using BACKUP email OTP + Account Recovery Key
    const recStartRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/start',
      payload: { email: backupEmail },
    });
    expect(recStartRes.statusCode).toBe(200);
    const forgotOtp = JSON.parse(recStartRes.body).devOtp as string;
    const { recoveryKeyHash } = deriveAccountRecoveryKeys(recoveryKey);

    const envRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/envelope',
      payload: { email: backupEmail, otpCode: forgotOtp, recoveryKeyHash },
    });
    expect(envRes.statusCode).toBe(200);
    const envBody = JSON.parse(envRes.body);
    const recoveredMk = unwrapMasterKeyWithRecoveryKey(
      envBody.recoveryWrappedMasterKey,
      envBody.recoveryWrappedMasterKeyNonce,
      recoveryKey,
    );
    expect(recoveredMk.masterKey).toEqual(masterKey);

    const newSalt = generateOpaqueKdfSalt();
    const newKeys = deriveAuthAndEncryptionKeysWithSalt(
      buildAuthKdfSaltString(newSalt, 2),
      resetPassword,
      5_000,
    );
    const newWrap = wrapMasterKey(recoveredMk.masterKey!, newKeys.encKey);

    const completeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/recovery/complete',
      payload: {
        email: backupEmail,
        otpCode: forgotOtp,
        recoveryKeyHash,
        newKdfSalt: newSalt,
        newKdfVersion: 2,
        newAuthKeyHash: newKeys.authKeyHash,
        newWrappedMasterKey: newWrap.wrappedMasterKey,
        newWrappedMasterKeyNonce: newWrap.wrappedMasterKeyNonce,
      },
    });
    expect(completeRes.statusCode).toBe(200);

    // Old password login fails; new password login succeeds & decrypts exact same Master Key
    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { identifier: newEmail, authKeyHash: v2Keys.authKeyHash, deviceId: 'dev-3' },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { identifier: 'alice', authKeyHash: newKeys.authKeyHash, deviceId: 'dev-3' },
    });
    expect(newLogin.statusCode).toBe(200);
    const newLoginBody = JSON.parse(newLogin.body);
    const finalMk = unwrapMasterKey(
      newLoginBody.wrappedMasterKey,
      newLoginBody.wrappedMasterKeyNonce,
      newKeys.encKey,
    );
    expect(finalMk.masterKey).toEqual(masterKey);

    // 9. Delete account rejects wrong password, succeeds with valid password
    const badDel = await app.inject({
      method: 'DELETE',
      url: '/api/auth/account',
      headers: { Authorization: `Bearer ${newLoginBody.accessToken}` },
      payload: { authKeyHash: v2Keys.authKeyHash },
    });
    expect(badDel.statusCode).toBe(401);

    const okDel = await app.inject({
      method: 'DELETE',
      url: '/api/auth/account',
      headers: { Authorization: `Bearer ${newLoginBody.accessToken}` },
      payload: { authKeyHash: newKeys.authKeyHash },
    });
    expect(okDel.statusCode).toBe(200);

    const afterDel = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { Authorization: `Bearer ${newLoginBody.accessToken}` },
    });
    expect(afterDel.statusCode).toBe(401);
  });
});
