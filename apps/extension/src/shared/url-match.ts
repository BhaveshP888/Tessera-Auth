import { z } from 'zod';

import type { Bookmark } from '@tessera/schemas';

export interface PageMetadata {
  url: string;
  title: string;
  description: string;
  faviconUrl: string;
  previewImageUrl: string;
}

export interface FetchPageMetadataResult {
  success: boolean;
  metadata?: PageMetadata;
  error?: string;
}

export interface FetchPageMetadataOptions {
  signal?: AbortSignal;
}

const METADATA_TIMEOUT_MS = 10_000;

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'yclid',
  '_hsenc',
  '_hsmi',
  'ref_src',
]);

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const RELATIVE_PREFIX_REGEX = /^(?:\/|\.\/|\.\.\/|\?|#)/;
const BARE_DOMAIN_REGEX = /^[^.\s@]+(\.[^.\s@]+)+$/;
const PORT_REGEX = /^\d{1,5}$/;

const RawMetadataDataSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  description: z.string().optional().default(''),
  faviconUrl: z.string().optional(),
  previewImageUrl: z.string().optional(),
  favicon: z.string().optional(),
  image: z.string().optional(),
});

const MetadataProxyResponseSchema = z.object({
  data: RawMetadataDataSchema,
});

const ErrorPayloadSchema = z.object({
  error: z.string().min(1),
});

function formatValidatedHttpUrl(parsed: URL): string {
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash) {
    return parsed.origin;
  }
  return parsed.toString();
}

function isValidBareAuthority(authority: string): boolean {
  if (!authority || /\s/.test(authority)) {
    return false;
  }

  let hostPart = authority;
  if (authority.startsWith('[')) {
    const closeBracketIndex = authority.indexOf(']');
    if (closeBracketIndex === -1) {
      return false;
    }
    hostPart = authority.slice(0, closeBracketIndex + 1);
    const remainder = authority.slice(closeBracketIndex + 1);
    if (remainder.length > 0) {
      if (!remainder.startsWith(':')) {
        return false;
      }
      const portStr = remainder.slice(1);
      if (!PORT_REGEX.test(portStr)) {
        return false;
      }
      const portNum = Number(portStr);
      if (portNum < 1 || portNum > 65_535) {
        return false;
      }
    }
    return true;
  }

  const colonIndex = authority.indexOf(':');
  if (colonIndex !== -1) {
    const portStr = authority.slice(colonIndex + 1);
    if (!PORT_REGEX.test(portStr)) {
      return false;
    }
    const portNum = Number(portStr);
    if (portNum < 1 || portNum > 65_535) {
      return false;
    }
    hostPart = authority.slice(0, colonIndex);
  }

  if (hostPart.toLowerCase() === 'localhost') {
    return true;
  }
  return BARE_DOMAIN_REGEX.test(hostPart);
}

/**
 * Validates and normalizes an HTTP/HTTPS URL, prepending `https://` for bare hostnames.
 * Rejects dangerous schemes (`javascript:`, `data:`, `file:`, `vbscript:`, etc.) and relative paths.
 */
export function validateHttpUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed) || RELATIVE_PREFIX_REGEX.test(trimmed)) {
    return null;
  }

  const hasHttpScheme = /^https?:\/\//i.test(trimmed);
  let candidate = trimmed;

  if (!hasHttpScheme) {
    if (trimmed.includes('://')) {
      return null;
    }
    const authoritySegment = trimmed.split(/[/?#]/, 1)[0] ?? '';
    if (!isValidBareAuthority(authoritySegment)) {
      return null;
    }
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return formatValidatedHttpUrl(parsed);
  } catch {
    return null;
  }
}

/**
 * Validates a Tessera server base URL (`http://` or `https://` only) and strips trailing slashes.
 */
export function validateServerUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed) || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Normalizes an HTTP/HTTPS URL for duplicate matching:
 * lowercases scheme/host, strips trailing slashes, strips tracking query params,
 * and sorts remaining query parameters deterministically.
 */
export function normalizeComparableUrl(rawUrl: string): string {
  const validUrl = validateHttpUrl(rawUrl);
  if (!validUrl) {
    return '';
  }

  const parsed = new URL(validUrl);
  const keysToDelete: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }

  parsed.searchParams.sort();
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const search = parsed.searchParams.toString();

  return `${parsed.origin}${cleanPath}${search ? `?${search}` : ''}${parsed.hash}`;
}

/**
 * Finds an existing non-deleted bookmark matching `targetUrl` by normalized URL.
 * Locked Vault items (`isVaultUnlocked === false` or empty `url`) are never inspected or matched.
 */
export function findDuplicateBookmark(
  bookmarks: readonly Bookmark[],
  targetUrl: string,
  isVaultUnlocked: boolean,
): Bookmark | null {
  const normalizedTarget = normalizeComparableUrl(targetUrl);
  if (!normalizedTarget) {
    return null;
  }

  for (const bookmark of bookmarks) {
    if (bookmark.deletedAt !== null) {
      continue;
    }
    if (typeof bookmark.url !== 'string' || !bookmark.url.trim()) {
      continue;
    }
    if (bookmark.isVault && !isVaultUnlocked) {
      continue;
    }

    const normalizedBookmarkUrl = normalizeComparableUrl(bookmark.url);
    if (normalizedBookmarkUrl && normalizedBookmarkUrl === normalizedTarget) {
      return bookmark;
    }
  }

  return null;
}

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const raw: unknown = await response.json();
    const parsed = ErrorPayloadSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data.error;
    }
  } catch {
    // Ignore non-JSON error bodies and fall back to status code.
  }
  return `Metadata request failed with status ${response.status}`;
}

/**
 * Fetches and validates page metadata via the Tessera server's `/api/proxy/metadata` endpoint.
 */
export async function fetchPageMetadata(
  serverUrl: string,
  targetUrl: string,
  fetchFn: typeof fetch = fetch,
  options?: FetchPageMetadataOptions,
): Promise<FetchPageMetadataResult> {
  const safeServerUrl = validateServerUrl(serverUrl);
  if (!safeServerUrl) {
    return { success: false, error: 'Invalid server URL' };
  }

  const safeTargetUrl = validateHttpUrl(targetUrl);
  if (!safeTargetUrl) {
    return { success: false, error: 'Invalid target URL' };
  }

  const timeoutSignal = AbortSignal.timeout(METADATA_TIMEOUT_MS);
  let signal: AbortSignal;
  let cleanupFallback: (() => void) | undefined;

  if (!options?.signal) {
    signal = timeoutSignal;
  } else if (typeof AbortSignal.any === 'function') {
    signal = AbortSignal.any([options.signal, timeoutSignal]);
  } else {
    const combined = new AbortController();
    const onCallerAbort = () => combined.abort(options.signal?.reason);
    const onTimeoutAbort = () => combined.abort(timeoutSignal.reason);
    if (options.signal.aborted) {
      combined.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
      timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
      cleanupFallback = () => {
        options.signal?.removeEventListener('abort', onCallerAbort);
        timeoutSignal.removeEventListener('abort', onTimeoutAbort);
      };
    }
    signal = combined.signal;
  }

  try {
    const response = await fetchFn(`${safeServerUrl}/api/proxy/metadata`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url: safeTargetUrl }),
      signal,
    });

    if (!response.ok) {
      return {
        success: false,
        error: await extractErrorMessage(response),
      };
    }

    const json: unknown = await response.json();
    const parsed = MetadataProxyResponseSchema.safeParse(json);
    if (!parsed.success) {
      return {
        success: false,
        error: 'Invalid metadata response schema',
      };
    }

    const item = parsed.data.data;
    const safeMetadataUrl = validateHttpUrl(item.url);
    if (!safeMetadataUrl) {
      return {
        success: false,
        error: 'Invalid metadata URL scheme',
      };
    }

    const rawFavicon = item.faviconUrl ?? item.favicon ?? '';
    const rawPreview = item.previewImageUrl ?? item.image ?? '';

    return {
      success: true,
      metadata: {
        url: safeMetadataUrl,
        title: item.title,
        description: item.description,
        faviconUrl: rawFavicon ? (validateHttpUrl(rawFavicon) ?? '') : '',
        previewImageUrl: rawPreview ? (validateHttpUrl(rawPreview) ?? '') : '',
      },
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to fetch metadata';
    return {
      success: false,
      error: message,
    };
  } finally {
    cleanupFallback?.();
  }
}
