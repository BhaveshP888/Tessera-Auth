/**
 * Tessera Content Bridge
 * Relays zero-secret sync pings between allowed Tessera web app origins and the extension MV3 runtime.
 * Intentionally dependency-free so the built IIFE bundle stays self-contained and minimal.
 */

const BRIDGE_CHANNEL = 'tessera-bridge' as const;

const DEFAULT_ALLOWED_HTTPS_ORIGINS = [
  'https://tesserabm.pages.dev',
  'https://tesserabm.vercel.app',
  'https://tessera-auth.vercel.app',
];

function resolveAllowedHttpsOrigins(): Set<string> {
  const raw = (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.['VITE_ALLOWED_BRIDGE_ORIGINS'];
  if (!raw || !raw.trim()) return new Set(DEFAULT_ALLOWED_HTTPS_ORIGINS);
  const parsed: string[] = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:' && url.origin === trimmed) {
        parsed.push(url.origin);
      }
    } catch {
      // Ignore malformed origins
    }
  }
  return new Set(parsed.length > 0 ? parsed : DEFAULT_ALLOWED_HTTPS_ORIGINS);
}

const ALLOWED_HTTPS_ORIGINS = resolveAllowedHttpsOrigins();

const ALLOWED_LOCAL_HTTP_HOSTNAMES = new Set<string>(['localhost', '127.0.0.1']);
const CONTROL_OR_SPACE_REGEX = /[\u0000-\u0020\u007f]/;

export interface BridgeWindowLike {
  location: { origin: string };
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface BridgeRuntimeLike {
  id?: string;
  sendMessage(message: unknown): unknown;
  onMessage: {
    addListener(
      listener: (
        message: unknown,
        sender: { id?: string },
        sendResponse: (response?: unknown) => void,
      ) => void,
    ): void;
    removeListener?(
      listener: (
        message: unknown,
        sender: { id?: string },
        sendResponse: (response?: unknown) => void,
      ) => void,
    ): void;
  };
}

/**
 * Strictly validates origins against Tessera's allowed local and production web origins.
 */
export function isAllowedBridgeOrigin(origin: string): boolean {
  if (typeof origin !== 'string' || !origin || CONTROL_OR_SPACE_REGEX.test(origin)) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.origin !== origin || parsed.username || parsed.password) {
    return false;
  }

  if (parsed.protocol === 'https:') {
    return ALLOWED_HTTPS_ORIGINS.has(parsed.origin);
  }

  if (parsed.protocol === 'http:' && ALLOWED_LOCAL_HTTP_HOSTNAMES.has(parsed.hostname)) {
    if (parsed.port === '') {
      return true;
    }
    const portNumber = Number(parsed.port);
    return Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65_535;
  }

  return false;
}

/**
 * Validates exact 2-key zero-secret `{ channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' }`.
 */
export function isWebMutationPostMessage(data: unknown): boolean {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return false;
  }
  const record = data as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    record['channel'] === BRIDGE_CHANNEL &&
    record['type'] === 'TESSERA_WEB_MUTATION'
  );
}

/**
 * Validates exact 1-key `{ type: 'TESSERA_SYNC_HINT' }` runtime message from background SW.
 */
export function isSyncHintRuntimeMessage(message: unknown): boolean {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return false;
  }
  const record = message as Record<string, unknown>;
  return Object.keys(record).length === 1 && record['type'] === 'TESSERA_SYNC_HINT';
}

function safeSendRuntimeMessage(runtime: BridgeRuntimeLike, payload: unknown): void {
  try {
    const result = runtime.sendMessage(payload);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      void (result as Promise<unknown>).catch(() => {
        // Ignore when MV3 service worker is inactive or extension context reloaded
      });
    }
  } catch {
    // Ignore invalidated extension context errors
  }
}

/**
 * Wires bidirectional zero-secret sync pings between `window` and `chrome.runtime`.
 */
export function registerContentBridge(
  win: BridgeWindowLike,
  runtime: BridgeRuntimeLike,
): () => void {
  const handleWindowMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== win) {
      return;
    }
    const currentOrigin = win.location.origin;
    if (event.origin !== currentOrigin || !isAllowedBridgeOrigin(event.origin)) {
      return;
    }
    if (!isWebMutationPostMessage(event.data)) {
      return;
    }
    safeSendRuntimeMessage(runtime, { type: 'TESSERA_WEB_MUTATION_HINT' });
  };

  const handleRuntimeMessage = (
    message: unknown,
    sender: { id?: string },
  ): void => {
    if (sender?.id && runtime.id && sender.id !== runtime.id) {
      return;
    }
    if (!isSyncHintRuntimeMessage(message)) {
      return;
    }
    const currentOrigin = win.location.origin;
    if (!isAllowedBridgeOrigin(currentOrigin)) {
      return;
    }
    win.postMessage(
      { channel: BRIDGE_CHANNEL, type: 'TESSERA_SYNC_HINT' },
      currentOrigin,
    );
  };

  win.addEventListener('message', handleWindowMessage);
  runtime.onMessage.addListener(handleRuntimeMessage);

  return () => {
    win.removeEventListener('message', handleWindowMessage);
    runtime.onMessage.removeListener?.(handleRuntimeMessage);
  };
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  registerContentBridge(window, chrome.runtime);
}
