import type { Bookmark } from '@tessera/schemas';

export interface PageMetadata {
  url: string;
  title: string;
  description: string;
  faviconUrl: string;
  previewImageUrl: string;
}

export interface DeriveLocalPageMetadataResult {
  success: boolean;
  metadata?: PageMetadata;
  error?: string;
}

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

const GENERIC_PAGE_TITLES = new Set([
  'new tab',
  'newtab',
  'new tab page',
  'untitled',
  'loading',
  'loading...',
  'loading…',
  'about:blank',
]);

export interface AutofillTitleDecision {
  currentTitle: string;
  initialTitle: string;
  lastAutofillTitle?: string | null;
  urlChanged: boolean;
  titleEdited: boolean;
}

/**
 * Decides whether local URL autofill may replace the current title. Empty
 * titles and generic browser placeholders (such as "New tab") are always
 * replaceable; a real page title is preserved unless the user changed the URL
 * or the title was previously produced by autofill. Manually edited titles are
 * never overwritten.
 */
export function shouldApplyAutofillTitle(decision: AutofillTitleDecision): boolean {
  const currentTitle = decision.currentTitle.trim();
  if (!currentTitle) return true;
  if (decision.titleEdited) return false;
  if (GENERIC_PAGE_TITLES.has(currentTitle.toLowerCase())) return true;

  const lastAutofillTitle = (decision.lastAutofillTitle ?? '').trim();
  if (lastAutofillTitle && currentTitle === lastAutofillTitle) return true;

  return decision.urlChanged && currentTitle === decision.initialTitle.trim();
}

/**
 * Derives safe bookmark metadata locally from the target URL without any
 * network request, server-side proxy, or third-party favicon service.
 */
export function deriveLocalPageMetadata(targetUrl: string): DeriveLocalPageMetadataResult {
  const safeTargetUrl = validateHttpUrl(targetUrl);
  if (!safeTargetUrl) {
    return { success: false, error: 'Invalid target URL' };
  }

  const parsed = new URL(safeTargetUrl);
  const host = parsed.hostname.replace(/^www\./, '');
  const label = host.split('.')[0] || host;
  const title = label ? label.charAt(0).toUpperCase() + label.slice(1) : host;

  return {
    success: true,
    metadata: {
      url: safeTargetUrl,
      title,
      description: '',
      faviconUrl: `${parsed.origin}/favicon.ico`,
      previewImageUrl: '',
    },
  };
}
