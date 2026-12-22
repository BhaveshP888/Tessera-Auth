import { afterEach, describe, expect, it } from 'bun:test';
import {
  ALLOWED_BRIDGE_ORIGIN_PATTERNS,
  BRIDGE_CHANNEL,
  createTimeoutFetch,
  isAllowedBridgeOrigin,
  parseBridgePostMessage,
  parseRuntimeMessage,
} from '../src/shared/bridge-protocol.js';
import {
  clearVaultSessionKey,
  configureSessionStorageAccess,
  consumePendingClip,
  persistVaultSessionKey,
  readVaultSessionKey,
  savePendingClip,
  type ChromeSessionStorageLike,
  type PendingClipDraft,
} from '../src/shared/vault-bridge.js';

interface MockSessionStorage extends ChromeSessionStorageLike {
  snapshot: () => Record<string, unknown>;
  accessLevels: Array<'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS'>;
}

function createMockSessionStorage(options?: {
  omitSetAccessLevel?: boolean;
  rejectSetAccessLevel?: boolean;
}): MockSessionStorage {
  const store = new Map<string, unknown>();
  const accessLevels: Array<'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS'> = [];

  const area: MockSessionStorage = {
    accessLevels,
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      await Promise.resolve();
      if (keys === undefined || keys === null) {
        return Object.fromEntries(store.entries());
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (store.has(key)) {
          result[key] = store.get(key);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      await Promise.resolve();
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const key of keyList) {
        store.delete(key);
      }
    },
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(store.entries());
    },
  };

  if (!options?.omitSetAccessLevel) {
    area.setAccessLevel = async (accessOptions) => {
      if (options?.rejectSetAccessLevel) {
        throw new Error('setAccessLevel unsupported');
      }
      accessLevels.push(accessOptions.accessLevel);
    };
  }

  return area;
}

const originalChrome = (globalThis as { chrome?: unknown }).chrome;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as { chrome?: unknown }).chrome;
  } else {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  }
});

describe('bridge-protocol', () => {
  it('exposes the expected channel and allowed origin patterns', () => {
    expect(BRIDGE_CHANNEL).toBe('tessera-bridge');
    expect(ALLOWED_BRIDGE_ORIGIN_PATTERNS).toEqual([
      'http://localhost',
      'http://127.0.0.1',
      'https://tesserabm.pages.dev',
      'https://tesserabm.vercel.app',
      'https://tessera-auth.vercel.app',
    ]);
  });

  it('parseBridgePostMessage accepts valid zero-secret messages and rejects extra properties or invalid inputs', () => {
    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_SYNC_HINT',
      }),
    ).toEqual({
      channel: 'tessera-bridge',
      type: 'TESSERA_SYNC_HINT',
    });

    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_WEB_MUTATION',
      }),
    ).toEqual({
      channel: 'tessera-bridge',
      type: 'TESSERA_WEB_MUTATION',
    });

    // Reject extra / secret properties (.strict())
    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_SYNC_HINT',
        token: 'jwt-secret',
      }),
    ).toBeNull();
    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_WEB_MUTATION',
        masterKey: 'base64-key',
      }),
    ).toBeNull();
    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_SYNC_HINT',
        extra: undefined,
      }),
    ).toBeNull();

    // Reject wrong channel, unknown type, missing fields, primitives, null
    expect(
      parseBridgePostMessage({
        channel: 'wrong-channel',
        type: 'TESSERA_SYNC_HINT',
      }),
    ).toBeNull();
    expect(
      parseBridgePostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_UNKNOWN',
      }),
    ).toBeNull();
    expect(parseBridgePostMessage({ channel: 'tessera-bridge' })).toBeNull();
    expect(parseBridgePostMessage({ type: 'TESSERA_SYNC_HINT' })).toBeNull();
    expect(parseBridgePostMessage(null)).toBeNull();
    expect(parseBridgePostMessage(undefined)).toBeNull();
    expect(parseBridgePostMessage('tessera-bridge')).toBeNull();
    expect(parseBridgePostMessage(123)).toBeNull();
    expect(parseBridgePostMessage([])).toBeNull();
  });

  it('parseRuntimeMessage accepts all valid extension runtime messages and rejects extra properties', () => {
    const validTypes = [
      'TESSERA_OPEN_SIDE_PANEL',
      'TESSERA_MUTATION_PUSHED',
      'TESSERA_WEB_MUTATION_HINT',
      'TESSERA_VAULT_LOCKED',
      'TESSERA_VAULT_UNLOCKED',
      'TESSERA_SYNC_NOW',
    ] as const;

    for (const type of validTypes) {
      expect(parseRuntimeMessage({ type })).toEqual({ type });
      expect(parseRuntimeMessage({ type, secret: 'nope' })).toBeNull();
    }

    expect(parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: 1 })).toEqual({
      type: 'TESSERA_OPEN_SIDE_PANEL',
      windowId: 1,
    });
    expect(parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: 0 })).toBeNull();
    expect(parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: -1 })).toBeNull();
    expect(parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: 1.5 })).toBeNull();
    expect(parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: '1' })).toBeNull();
    expect(
      parseRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: 1, secret: 'nope' }),
    ).toBeNull();

    expect(parseRuntimeMessage({ type: 'TESSERA_SYNC_HINT' })).toBeNull();
    expect(parseRuntimeMessage({ type: 'UNKNOWN' })).toBeNull();
    expect(parseRuntimeMessage(null)).toBeNull();
    expect(parseRuntimeMessage('TESSERA_SYNC_NOW')).toBeNull();
  });

  it('isAllowedBridgeOrigin strictly allows only expected Tessera web origins', () => {
    expect(isAllowedBridgeOrigin('http://localhost')).toBe(true);
    expect(isAllowedBridgeOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedBridgeOrigin('http://127.0.0.1')).toBe(true);
    expect(isAllowedBridgeOrigin('http://127.0.0.1:8787')).toBe(true);
    expect(isAllowedBridgeOrigin('https://tesserabm.pages.dev')).toBe(true);
    expect(isAllowedBridgeOrigin('https://tesserabm.vercel.app')).toBe(true);
    expect(isAllowedBridgeOrigin('https://tessera-auth.vercel.app')).toBe(true);

    // Reject spoofed, prefix-matched, HTTP-downgraded, path-appended, or unknown origins
    expect(isAllowedBridgeOrigin('https://evil.example.com')).toBe(false);
    expect(isAllowedBridgeOrigin('http://localhost.evil.com')).toBe(false);
    expect(isAllowedBridgeOrigin('http://127.0.0.1.evil.com')).toBe(false);
    expect(isAllowedBridgeOrigin('https://tesserabm.vercel.app.evil.com')).toBe(false);
    expect(isAllowedBridgeOrigin('https://sub.tesserabm.vercel.app')).toBe(false);
    expect(isAllowedBridgeOrigin('http://tesserabm.vercel.app')).toBe(false);
    expect(isAllowedBridgeOrigin('https://localhost:3000')).toBe(false);
    expect(isAllowedBridgeOrigin('https://tesserabm.vercel.app:8443')).toBe(false);
    expect(isAllowedBridgeOrigin('http://localhost:3000/')).toBe(false);
    expect(isAllowedBridgeOrigin('http://localhost:3000/bookmarks')).toBe(false);
    expect(isAllowedBridgeOrigin('http://user:pass@localhost:3000')).toBe(false);
    expect(isAllowedBridgeOrigin('null')).toBe(false);
    expect(isAllowedBridgeOrigin('')).toBe(false);
  });

  it('createTimeoutFetch attaches AbortSignal.timeout when signal is omitted and preserves explicit signal', async () => {
    const capturedSignals: Array<AbortSignal | undefined | null> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      capturedSignals.push(init?.signal);
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const timeoutFetch = createTimeoutFetch(mockFetch, 5_000);
    await timeoutFetch('https://tesserabm.vercel.app/api/health');
    expect(capturedSignals[0]).toBeInstanceOf(AbortSignal);
    expect(capturedSignals[0]?.aborted).toBe(false);

    const customController = new AbortController();
    await timeoutFetch('https://tesserabm.vercel.app/api/health', {
      method: 'POST',
      signal: customController.signal,
    });
    expect(capturedSignals[1]).toBe(customController.signal);

    expect(() => createTimeoutFetch(mockFetch, 0)).toThrow(RangeError);
    expect(() => createTimeoutFetch(mockFetch, -100)).toThrow(RangeError);
    expect(() => createTimeoutFetch(mockFetch, Number.NaN)).toThrow(RangeError);
  });

  it('createTimeoutFetch aborts hanging requests once timeout elapses', async () => {
    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('Aborted'));
        });
      });
    }) as typeof fetch;

    const fastTimeoutFetch = createTimeoutFetch(hangingFetch, 25);
    await expect(fastTimeoutFetch('https://tesserabm.vercel.app/api/sync')).rejects.toThrow();
  });
});

describe('vault-bridge', () => {
  it('configureSessionStorageAccess sets TRUSTED_CONTEXTS and safely handles missing or throwing APIs', async () => {
    const sessionArea = createMockSessionStorage();
    await configureSessionStorageAccess(sessionArea);
    expect(sessionArea.accessLevels).toEqual(['TRUSTED_CONTEXTS']);

    const noAccessLevelArea = createMockSessionStorage({ omitSetAccessLevel: true });
    await expect(configureSessionStorageAccess(noAccessLevelArea)).resolves.toBeUndefined();

    const throwingArea = createMockSessionStorage({ rejectSetAccessLevel: true });
    await expect(configureSessionStorageAccess(throwingArea)).resolves.toBeUndefined();

    await expect(configureSessionStorageAccess()).resolves.toBeUndefined();
  });

  it('persistVaultSessionKey, readVaultSessionKey, and clearVaultSessionKey manage a 32-byte key in session storage', async () => {
    const sessionArea = createMockSessionStorage();
    const keyBytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      keyBytes[i] = (i * 7 + 13) & 0xff;
    }

    expect(await readVaultSessionKey(sessionArea)).toBeNull();

    await persistVaultSessionKey(keyBytes, sessionArea);
    const restored = await readVaultSessionKey(sessionArea);
    expect(restored).toBeInstanceOf(Uint8Array);
    expect(restored).toEqual(keyBytes);

    await clearVaultSessionKey(sessionArea);
    expect(await readVaultSessionKey(sessionArea)).toBeNull();
    expect(sessionArea.snapshot()).toEqual({});
  });

  it('rejects non-32-byte keys on persist and returns null for corrupted session values', async () => {
    const sessionArea = createMockSessionStorage();
    await expect(persistVaultSessionKey(new Uint8Array(16), sessionArea)).rejects.toThrow();

    // Inject malformed data directly into session storage
    await sessionArea.set({
      tessera_session_vault_master_key: { keyB64: 'not-32-bytes', unlockedAt: Date.now() },
    });
    expect(await readVaultSessionKey(sessionArea)).toBeNull();

    await sessionArea.set({
      tessera_session_vault_master_key: 'raw-string-invalid',
    });
    expect(await readVaultSessionKey(sessionArea)).toBeNull();
  });

  it('savePendingClip and consumePendingClip return the draft once and clear it', async () => {
    const sessionArea = createMockSessionStorage();
    const draft: PendingClipDraft = {
      url: 'https://example.com/articles/local-first',
      title: 'Local-First Software',
      notes: '"You own your data"',
    };

    expect(await consumePendingClip(sessionArea)).toBeNull();

    await savePendingClip(draft, sessionArea);
    expect(await consumePendingClip(sessionArea)).toEqual(draft);
    expect(await consumePendingClip(sessionArea)).toBeNull();
    expect(sessionArea.snapshot()).toEqual({});

    await expect(
      savePendingClip({ url: 'javascript:alert(1)', title: 'XSS', notes: '' }, sessionArea),
    ).rejects.toThrow();
  });

  it('never falls back to chrome.storage.local when chrome.storage.session is unavailable', async () => {
    let localTouched = false;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          async get() {
            localTouched = true;
            return {};
          },
          async set() {
            localTouched = true;
          },
          async remove() {
            localTouched = true;
          },
        },
      },
    };

    const key = new Uint8Array(32).fill(9);
    await expect(configureSessionStorageAccess()).resolves.toBeUndefined();
    await expect(persistVaultSessionKey(key)).resolves.toBeUndefined();
    expect(await readVaultSessionKey()).toBeNull();
    await expect(clearVaultSessionKey()).resolves.toBeUndefined();
    await expect(
      savePendingClip({ url: 'https://example.com', title: 'Ex', notes: '' }),
    ).resolves.toBeUndefined();
    expect(await consumePendingClip()).toBeNull();
    expect(localTouched).toBe(false);
  });
});
