import { z } from 'zod';

export const BRIDGE_CHANNEL = 'tessera-bridge' as const;

const DEFAULT_ALLOWED_HTTPS_ORIGINS = [
  'https://tesserabm.pages.dev',
  'https://tesserabm.vercel.app',
  'https://tessera-auth.vercel.app',
] as const;

function configuredHttpsOrigins(): string[] {
  const raw = (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.['VITE_ALLOWED_BRIDGE_ORIGINS'];
  if (!raw || !raw.trim()) return [...DEFAULT_ALLOWED_HTTPS_ORIGINS];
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
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_ALLOWED_HTTPS_ORIGINS];
}

const ALLOWED_HTTPS_ORIGINS = new Set<string>(configuredHttpsOrigins());

export const ALLOWED_BRIDGE_ORIGIN_PATTERNS: readonly string[] = [
  'http://localhost',
  'http://127.0.0.1',
  ...Array.from(ALLOWED_HTTPS_ORIGINS),
];

const ALLOWED_LOCAL_HTTP_HOSTNAMES = new Set<string>(['localhost', '127.0.0.1']);

const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const CONTROL_OR_SPACE_REGEX = /[\u0000-\u0020\u007f]/;

export const BridgePostMessageSchema = z
  .object({
    channel: z.literal(BRIDGE_CHANNEL),
    type: z.enum(['TESSERA_SYNC_HINT', 'TESSERA_WEB_MUTATION']),
  })
  .strict();

export type BridgePostMessage = z.infer<typeof BridgePostMessageSchema>;

export const ExtensionRuntimeMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('TESSERA_OPEN_SIDE_PANEL'),
      windowId: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ type: z.literal('TESSERA_MUTATION_PUSHED') }).strict(),
  z.object({ type: z.literal('TESSERA_WEB_MUTATION_HINT') }).strict(),
  z.object({ type: z.literal('TESSERA_VAULT_LOCKED') }).strict(),
  z.object({ type: z.literal('TESSERA_VAULT_UNLOCKED') }).strict(),
  z.object({ type: z.literal('TESSERA_SYNC_NOW') }).strict(),
  z.object({ type: z.literal('TESSERA_SAVE_ALL_TABS') }).strict(),
]);

export type ExtensionRuntimeMessage = z.infer<typeof ExtensionRuntimeMessageSchema>;

/**
 * Strictly validates `window.postMessage` origins against Tessera's allowed local
 * development and production origins. Never performs prefix matching.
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
 * Parses and validates an inbound `window.postMessage` payload using a strict Zod schema.
 */
export function parseBridgePostMessage(data: unknown): BridgePostMessage | null {
  const parsed = BridgePostMessageSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses and validates an inbound `chrome.runtime` message using a strict Zod schema.
 */
export function parseRuntimeMessage(data: unknown): ExtensionRuntimeMessage | null {
  const parsed = ExtensionRuntimeMessageSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Wraps `fetch` so requests without an explicit `signal` fail fast with
 * `AbortSignal.timeout(timeoutMs)` instead of stalling UI or MV3 Service Worker turns.
 */
export function createTimeoutFetch(
  baseFetch: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): typeof fetch {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number.');
  }

  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal) {
      return baseFetch(input, init);
    }

    return baseFetch(input, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  };
}
