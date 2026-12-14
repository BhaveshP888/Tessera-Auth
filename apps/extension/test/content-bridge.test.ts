import { describe, expect, it } from 'bun:test';

import {
  isAllowedBridgeOrigin,
  isSyncHintRuntimeMessage,
  isWebMutationPostMessage,
  registerContentBridge,
  type BridgeRuntimeLike,
  type BridgeWindowLike,
} from '../src/content-bridge.js';

function createMockWindow(origin: string): {
  win: BridgeWindowLike;
  posted: Array<{ message: unknown; targetOrigin: string }>;
  dispatchWindowMessage: (event: Partial<MessageEvent<unknown>>) => void;
} {
  const listeners = new Set<(event: MessageEvent<unknown>) => void>();
  const posted: Array<{ message: unknown; targetOrigin: string }> = [];

  const win: BridgeWindowLike = {
    location: { origin },
    addEventListener(type, listener) {
      if (type === 'message') {
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        listeners.delete(listener);
      }
    },
    postMessage(message, targetOrigin) {
      posted.push({ message, targetOrigin });
    },
  };

  return {
    win,
    posted,
    dispatchWindowMessage(event) {
      for (const listener of listeners) {
        listener(event as MessageEvent<unknown>);
      }
    },
  };
}

function createMockRuntime(runtimeId = 'ext-id'): {
  runtime: BridgeRuntimeLike;
  sent: unknown[];
  dispatchRuntimeMessage: (message: unknown, sender?: { id?: string }) => void;
} {
  const listeners = new Set<
    (message: unknown, sender: { id?: string }, sendResponse: (response?: unknown) => void) => void
  >();
  const sent: unknown[] = [];

  const runtime: BridgeRuntimeLike = {
    id: runtimeId,
    sendMessage(message) {
      sent.push(message);
      return Promise.resolve();
    },
    onMessage: {
      addListener(listener) {
        listeners.add(listener);
      },
      removeListener(listener) {
        listeners.delete(listener);
      },
    },
  };

  return {
    runtime,
    sent,
    dispatchRuntimeMessage(message, sender = { id: runtimeId }) {
      for (const listener of listeners) {
        listener(message, sender, () => {});
      }
    },
  };
}

describe('content-bridge', () => {
  it('validates allowed origins identically to bridge-protocol', () => {
    expect(isAllowedBridgeOrigin('http://localhost')).toBe(true);
    expect(isAllowedBridgeOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedBridgeOrigin('http://127.0.0.1:8787')).toBe(true);
    expect(isAllowedBridgeOrigin('https://tesserabm.vercel.app')).toBe(true);
    expect(isAllowedBridgeOrigin('https://tessera-auth.vercel.app')).toBe(true);

    expect(isAllowedBridgeOrigin('https://evil.example.com')).toBe(false);
    expect(isAllowedBridgeOrigin('http://localhost.evil.com')).toBe(false);
    expect(isAllowedBridgeOrigin('https://sub.tesserabm.vercel.app')).toBe(false);
    expect(isAllowedBridgeOrigin('http://tesserabm.vercel.app')).toBe(false);
    expect(isAllowedBridgeOrigin('http://user:pass@localhost:3000')).toBe(false);
    expect(isAllowedBridgeOrigin('null')).toBe(false);
  });

  it('enforces exact structural checks for zero-secret bridge messages', () => {
    expect(
      isWebMutationPostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_WEB_MUTATION',
      }),
    ).toBe(true);

    expect(
      isWebMutationPostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_WEB_MUTATION',
        token: 'secret',
      }),
    ).toBe(false);
    expect(
      isWebMutationPostMessage({
        channel: 'tessera-bridge',
        type: 'TESSERA_SYNC_HINT',
      }),
    ).toBe(false);
    expect(isWebMutationPostMessage(null)).toBe(false);
    expect(isWebMutationPostMessage(['tessera-bridge'])).toBe(false);

    expect(isSyncHintRuntimeMessage({ type: 'TESSERA_SYNC_HINT' })).toBe(true);
    expect(isSyncHintRuntimeMessage({ type: 'TESSERA_SYNC_HINT', extra: true })).toBe(false);
    expect(isSyncHintRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' })).toBe(false);
  });

  it('forwards valid web mutation pings and rejects spoofed or extra-key messages', () => {
    const { win, dispatchWindowMessage } = createMockWindow('http://localhost:3000');
    const { runtime, sent } = createMockRuntime();
    const cleanup = registerContentBridge(win, runtime);

    // Valid
    dispatchWindowMessage({
      source: win as unknown as Window,
      origin: 'http://localhost:3000',
      data: { channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' },
    });
    expect(sent).toEqual([{ type: 'TESSERA_WEB_MUTATION_HINT' }]);

    // Wrong source (e.g. iframe)
    dispatchWindowMessage({
      source: {} as Window,
      origin: 'http://localhost:3000',
      data: { channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' },
    });
    // Mismatched origin
    dispatchWindowMessage({
      source: win as unknown as Window,
      origin: 'https://tesserabm.vercel.app',
      data: { channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' },
    });
    // Extra secret key
    dispatchWindowMessage({
      source: win as unknown as Window,
      origin: 'http://localhost:3000',
      data: { channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION', jwt: 'leak' },
    });
    expect(sent).toHaveLength(1);

    cleanup();
  });

  it('relays TESSERA_SYNC_HINT from background runtime to allowed window origin only', () => {
    const { win, posted, dispatchWindowMessage } = createMockWindow('https://tesserabm.vercel.app');
    const { runtime, dispatchRuntimeMessage } = createMockRuntime('ext-1');
    const cleanup = registerContentBridge(win, runtime);

    dispatchRuntimeMessage({ type: 'TESSERA_SYNC_HINT' }, { id: 'ext-1' });
    expect(posted).toEqual([
      {
        message: { channel: 'tessera-bridge', type: 'TESSERA_SYNC_HINT' },
        targetOrigin: 'https://tesserabm.vercel.app',
      },
    ]);

    // Wrong sender extension id or invalid payload should be ignored
    dispatchRuntimeMessage({ type: 'TESSERA_SYNC_HINT' }, { id: 'other-ext' });
    dispatchRuntimeMessage({ type: 'TESSERA_SYNC_HINT', secret: 'nope' }, { id: 'ext-1' });
    expect(posted).toHaveLength(1);
    cleanup();

    // Disallowed window origin should never receive postMessage or send runtime hints
    const evilWin = createMockWindow('https://evil.example.com');
    const evilRuntime = createMockRuntime('ext-1');
    const cleanupEvil = registerContentBridge(evilWin.win, evilRuntime.runtime);
    evilRuntime.dispatchRuntimeMessage({ type: 'TESSERA_SYNC_HINT' }, { id: 'ext-1' });
    evilWin.dispatchWindowMessage({
      source: evilWin.win as unknown as Window,
      origin: 'https://evil.example.com',
      data: { channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' },
    });
    expect(evilWin.posted).toEqual([]);
    expect(evilRuntime.sent).toEqual([]);
    cleanupEvil();
    void dispatchWindowMessage;
  });
});
