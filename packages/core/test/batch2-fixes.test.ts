import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  createPasskeyVaultEnvelope,
  unwrapPasskeyVaultKey,
} from '../src/index.js';

describe('Batch 2 auth, session, passkey & logout isolation fixes', () => {
  it('C4: createPasskeyVaultEnvelope preserves prfSalt separately from HKDF salt', () => {
    const vaultMasterKey = new Uint8Array(32).fill(4);
    const prfOutput = new Uint8Array(32).fill(9);
    const prfSalt = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // base64url 32 zero bytes

    const env = createPasskeyVaultEnvelope({
      vaultMasterKey,
      prfOutput,
      credentialId: 'cred-1',
      prfSalt,
      rpId: 'vault.example',
      label: 'Test Passkey',
    });

    expect(env.success).toBe(true);
    if (!env.success) return;
    expect(env.config.prfSalt).toBe(prfSalt);
    expect(env.config.salt).not.toBe(prfSalt);

    const unwrapped = unwrapPasskeyVaultKey(env.config, prfOutput);
    expect(unwrapped.success).toBe(true);
    if (unwrapped.success) {
      expect(unwrapped.vaultMasterKey).toEqual(vaultMasterKey);
    }
  });

  it('C5: logoutAccount wipes unlocked vault, bookmarks, pendingDeltas, gistConfig PAT, tombstones, and rotates masterKey', async () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({
      storage,
      prefix: 'tessera_',
      perRecordBookmarks: true,
      syncServerUrl: 'https://relay.invalid',
      fetchFn: (async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
    });

    const originalMasterKey = engine.getMasterKeyBase64();
    engine.setAuthToken('tok-user-a');
    engine.setAuthUser({
      id: 'u-a',
      email: 'alice@example.com',
      totpEnabled: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    engine.setupVault('1234567', 5, 5);
    const normal = engine.addBookmark({ url: 'https://normal.example', title: 'Normal A' });
    const secret = engine.addBookmark({
      url: 'https://secret.example',
      title: 'Secret A',
      isVault: true,
    });
    engine.addCollection('Folder A', '#60a5fa');
    engine.addTag('tag-a');
    engine.setGistConfig({ token: 'ghp_super_secret_pat', gistId: 'abc123' });

    await engine.logoutAccount();

    expect(engine.getAuthToken()).toBeNull();
    expect(engine.getAuthUser()).toBeNull();
    expect(engine.isVaultUnlocked()).toBe(false);
    expect(engine.getVaultConfig().isConfigured).toBe(false);
    expect(engine.getBookmarks().length).toBe(0);
    expect(engine.getCollections().length).toBe(0);
    expect(engine.getTags().length).toBe(0);
    expect(engine.getPendingDeltasCount()).toBe(0);
    expect(engine.getGistConfig().token).toBe('');
    expect(engine.getMasterKeyBase64()).not.toBe(originalMasterKey);
    expect(storage.getItem(`tessera_bm_${normal.id}`)).toBeNull();
    expect(storage.getItem(`tessera_bm_${secret.id}`)).toBeNull();
    expect(storage.getItem('tessera_bm_index')).toBeNull();
  });

  it('H14: checkAuthSession preserves session on transient 429/503 errors and logs out on explicit 401 refresh rejection', async () => {
    let meStatus = 503;
    let refreshStatus = 429;
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({
      storage,
      prefix: 'tessera_',
      syncServerUrl: 'https://relay.invalid',
      fetchFn: (async (url: string) => {
        if (url.endsWith('/api/auth/me')) {
          return new Response(JSON.stringify({ error: 'busy' }), { status: meStatus });
        }
        if (url.endsWith('/api/auth/refresh')) {
          return new Response(JSON.stringify({ error: 'rate limited' }), {
            status: refreshStatus,
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    engine.setAuthToken('tok-valid');
    storage.setItem('tessera_refreshToken', 'rt-valid');
    engine.addBookmark({ url: 'https://keep.example', title: 'Keep Me' });

    // 1. /api/auth/me returns 503 -> must NOT log out.
    const r503 = await engine.checkAuthSession();
    expect(r503.success).toBe(false);
    expect(engine.getAuthToken()).toBe('tok-valid');
    expect(engine.getBookmarks().length).toBe(1);

    // 2. /api/auth/me returns 401 and /api/auth/refresh returns 429 -> must NOT log out.
    meStatus = 401;
    refreshStatus = 429;
    const r429 = await engine.checkAuthSession();
    expect(r429.success).toBe(false);
    expect(engine.getAuthToken()).toBe('tok-valid');
    expect(engine.getBookmarks().length).toBe(1);

    // 3. /api/auth/me returns 401 and /api/auth/refresh returns 401 -> MUST log out & wipe.
    refreshStatus = 401;
    const r401 = await engine.checkAuthSession();
    expect(r401.success).toBe(false);
    expect(engine.getAuthToken()).toBeNull();
    expect(engine.getBookmarks().length).toBe(0);
  });

  it('M2 & M5: loginAccount fails closed on /login/params 500/429 and on missing wrappedMasterKey', async () => {
    let paramsStatus = 429;
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'tessera_',
      syncServerUrl: 'https://relay.invalid',
      fetchFn: (async (url: string) => {
        if (url.endsWith('/api/auth/login/params')) {
          if (paramsStatus === 200) {
            return new Response(
              JSON.stringify({ kdfSalt: 'aa'.repeat(32), kdfVersion: 2 }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ error: 'Too many requests' }), {
            status: paramsStatus,
          });
        }
        if (url.endsWith('/api/auth/login')) {
          return new Response(
            JSON.stringify({
              accessToken: 'tok-no-key',
              user: { id: 'u1', email: 'u@example.com', totpEnabled: false },
              // Intentionally omit wrappedMasterKey & wrappedMasterKeyNonce
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as typeof fetch,
    });

    // 429 on /login/params must fail without submitting /login.
    const r429 = await engine.loginAccount('u@example.com', 'password-123', 'dev', 1);
    expect(r429.success).toBe(false);
    expect(r429.error).toContain('Too many requests');
    expect(engine.getAuthToken()).toBeNull();

    // Missing wrappedMasterKey on /login must fail closed without storing authToken.
    paramsStatus = 200;
    const rMissingKey = await engine.loginAccount('u@example.com', 'password-123', 'dev', 1);
    expect(rMissingKey.success).toBe(false);
    expect(rMissingKey.error).toContain('missing encrypted master key');
    expect(engine.getAuthToken()).toBeNull();
  });
});
