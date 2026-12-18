import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_SERVER_URL,
  ExtensionStorageAdapter,
  getExtensionSettings,
  setExtensionSettings,
  type ChromeStorageAreaLike,
} from '../src/shared/storage-adapter.js';

interface MockStorageOptions {
  initial?: Record<string, unknown>;
  writeDelayMs?: number;
}

function createMockStorageArea(options: MockStorageOptions = {}): ChromeStorageAreaLike & {
  snapshot: () => Record<string, unknown>;
  setWriteGate: (gate: Promise<void> | null) => void;
} {
  const data = new Map<string, unknown>(Object.entries(options.initial ?? {}));
  let writeGate: Promise<void> | null = null;

  const waitForWrite = async (): Promise<void> => {
    if (options.writeDelayMs && options.writeDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, options.writeDelayMs));
    }
    if (writeGate) {
      await writeGate;
    }
  };

  return {
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      await Promise.resolve();
      if (keys === undefined || keys === null) {
        return Object.fromEntries(data.entries());
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (data.has(key)) {
          result[key] = data.get(key);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await waitForWrite();
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      await waitForWrite();
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const key of keyList) {
        data.delete(key);
      }
    },
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(data.entries());
    },
    setWriteGate(gate: Promise<void> | null): void {
      writeGate = gate;
    },
  };
}

describe('ExtensionStorageAdapter & Extension Settings', () => {
  it('pre-hydrates prefixed keys synchronously on create while ignoring unrelated keys', async () => {
    const mockArea = createMockStorageArea({
      initial: {
        tessera_v1_deviceId: 'device-123',
        tessera_v1_bookmarks: '[{"id":"b1"}]',
        tessera_v1_count: 42,
        tessera_ext_server_url: 'https://custom.tessera.example',
        unrelated_key: 'should-be-ignored',
      },
    });

    const adapter = await ExtensionStorageAdapter.create('tessera_v1_', mockArea);

    expect(adapter.getItem('tessera_v1_deviceId')).toBe('device-123');
    expect(adapter.getItem('tessera_v1_bookmarks')).toBe('[{"id":"b1"}]');
    expect(adapter.getItem('tessera_v1_count')).toBe('42');
    expect(adapter.getItem('tessera_ext_server_url')).toBeNull();
    expect(adapter.getItem('unrelated_key')).toBeNull();
    expect(adapter.getItem('tessera_v1_missing')).toBeNull();
  });

  it('updates getItem synchronously on setItem/removeItem and persists to storage once flush resolves', async () => {
    const mockArea = createMockStorageArea();
    let releaseWrites!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseWrites = resolve;
    });
    mockArea.setWriteGate(gate);

    const adapter = await ExtensionStorageAdapter.create('tessera_v1_', mockArea);

    adapter.setItem('tessera_v1_alpha', 'one');
    adapter.setItem('tessera_v1_beta', 'two');
    adapter.removeItem('tessera_v1_alpha');
    adapter.setItem('tessera_v1_gamma', 'three');

    // Synchronous in-memory reads reflect latest mutations immediately
    expect(adapter.getItem('tessera_v1_alpha')).toBeNull();
    expect(adapter.getItem('tessera_v1_beta')).toBe('two');
    expect(adapter.getItem('tessera_v1_gamma')).toBe('three');

    // Underlying async storage has not received gated writes yet
    expect(mockArea.snapshot()).toEqual({});

    let flushed = false;
    const flushPromise = adapter.flush().then(() => {
      flushed = true;
    });

    await Promise.resolve();
    expect(flushed).toBe(false);

    releaseWrites();
    await flushPromise;

    expect(flushed).toBe(true);
    expect(mockArea.snapshot()).toEqual({
      tessera_v1_beta: 'two',
      tessera_v1_gamma: 'three',
    });
  });

  it('clearPrefix removes all prefixed keys from memory and storage while leaving unrelated keys intact and awaiting queued writes', async () => {
    const mockArea = createMockStorageArea({
      initial: {
        tessera_v1_authToken: 'secret-token',
        tessera_v1_bookmarks: '[{"id":"1"}]',
        tessera_ext_server_url: 'https://tesserabm.vercel.app',
      },
      writeDelayMs: 10,
    });

    const adapter = await ExtensionStorageAdapter.create('tessera_v1_', mockArea);

    // Enqueue a delayed write immediately before clearPrefix to verify serialization
    adapter.setItem('tessera_v1_pending', 'must-not-resurrect');
    const clearPromise = adapter.clearPrefix();

    expect(adapter.getItem('tessera_v1_authToken')).toBeNull();
    expect(adapter.getItem('tessera_v1_bookmarks')).toBeNull();
    expect(adapter.getItem('tessera_v1_pending')).toBeNull();

    await Promise.all([clearPromise, adapter.flush()]);

    expect(mockArea.snapshot()).toEqual({
      tessera_ext_server_url: 'https://tesserabm.vercel.app',
    });

    // Synchronous clear() also clears prefixed keys without touching unrelated keys
    adapter.setItem('tessera_v1_temp', 'value');
    adapter.clear();
    expect(adapter.getItem('tessera_v1_temp')).toBeNull();
    await adapter.flush();
    expect(mockArea.snapshot()).toEqual({
      tessera_ext_server_url: 'https://tesserabm.vercel.app',
    });
  });

  it('reloadFromStorage picks up external additions, updates, and deletions written directly to storage', async () => {
    const mockArea = createMockStorageArea({
      initial: {
        tessera_v1_deviceId: 'dev-1',
        tessera_v1_oldKey: 'stale',
        tessera_ext_server_url: 'https://tesserabm.vercel.app',
      },
    });

    const adapter = await ExtensionStorageAdapter.create('tessera_v1_', mockArea);
    expect(adapter.getItem('tessera_v1_deviceId')).toBe('dev-1');
    expect(adapter.getItem('tessera_v1_oldKey')).toBe('stale');

    // Simulate external writes from another extension context (e.g., background worker)
    await mockArea.set({
      tessera_v1_deviceId: 'dev-2',
      tessera_v1_synced: 'true',
      tessera_ext_server_url: 'http://localhost:8787',
    });
    await mockArea.remove('tessera_v1_oldKey');

    await adapter.reloadFromStorage();

    expect(adapter.getItem('tessera_v1_deviceId')).toBe('dev-2');
    expect(adapter.getItem('tessera_v1_synced')).toBe('true');
    expect(adapter.getItem('tessera_v1_oldKey')).toBeNull();
    expect(adapter.getItem('tessera_ext_server_url')).toBeNull();
  });

  it('getExtensionSettings and setExtensionSettings default to DEFAULT_SERVER_URL, strip trailing slashes, and reject/ignore invalid URLs', async () => {
    const mockArea = createMockStorageArea();

    // Default when unset
    expect(await getExtensionSettings(mockArea)).toEqual({
      serverUrl: DEFAULT_SERVER_URL,
    });

    // Valid HTTP/HTTPS URLs normalize by stripping trailing slashes
    const updated = await setExtensionSettings({ serverUrl: 'http://localhost:8787///' }, mockArea);
    expect(updated).toEqual({ serverUrl: 'http://localhost:8787' });
    expect(await getExtensionSettings(mockArea)).toEqual({ serverUrl: 'http://localhost:8787' });
    expect(await setExtensionSettings({}, mockArea)).toEqual({ serverUrl: 'http://localhost:8787' });

    const httpsUpdated = await setExtensionSettings(
      { serverUrl: 'https://tesserabm.vercel.app/' },
      mockArea,
    );
    expect(httpsUpdated).toEqual({ serverUrl: 'https://tesserabm.vercel.app' });
    // Restore localhost for subsequent assertion
    await setExtensionSettings({ serverUrl: 'http://localhost:8787' }, mockArea);

    // Invalid URLs are rejected on set and do not overwrite valid stored URL
    await expect(
      setExtensionSettings({ serverUrl: 'javascript:alert(1)' }, mockArea),
    ).rejects.toThrow();
    await expect(setExtensionSettings({ serverUrl: 'ftp://files.example.com' }, mockArea)).rejects.toThrow();
    await expect(setExtensionSettings({ serverUrl: 'not a url' }, mockArea)).rejects.toThrow();
    await expect(setExtensionSettings({ serverUrl: '   ' }, mockArea)).rejects.toThrow();

    expect(await getExtensionSettings(mockArea)).toEqual({ serverUrl: 'http://localhost:8787' });

    // Corrupted/non-HTTP(S) stored value is ignored by getExtensionSettings and falls back to DEFAULT_SERVER_URL
    await mockArea.set({ tessera_ext_server_url: 'javascript:alert(1)' });
    expect(await getExtensionSettings(mockArea)).toEqual({
      serverUrl: DEFAULT_SERVER_URL,
    });
  });
});
