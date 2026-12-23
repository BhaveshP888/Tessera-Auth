import { isPrivateOrLocalHost, sanitizeFaviconUrl } from '@tessera/core';
import { validateHttpUrl } from './url-match.js';

export interface CapturedPageMetadata {
  url: string;
  title: string;
  description: string;
  faviconUrl: string;
  previewImageUrl: string;
  selectedText: string;
}

interface RawDomMetadata {
  title?: string;
  description?: string;
  faviconUrl?: string;
  previewImageUrl?: string;
  selectedText?: string;
}

const MAX_TITLE_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_SELECTION_LENGTH = 4000;

/**
 * Self-contained DOM extractor executed strictly on-device inside the active tab
 * via `chrome.scripting.executeScript`. Must NOT reference outer closures or imports.
 */
export function extractPageMetadataFromDom(): RawDomMetadata {
  const getMetaContent = (selectors: string[]): string => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const content = el?.getAttribute('content')?.trim();
      if (content) return content;
    }
    return '';
  };

  const resolveHttpUrl = (raw: string | null | undefined): string => {
    if (!raw) return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const resolved = new URL(trimmed, document.baseURI);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
        return '';
      }
      return resolved.toString();
    } catch {
      return '';
    }
  };

  const pickBestFavicon = (): string => {
    const links = Array.from(
      document.querySelectorAll(
        'link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]',
      ),
    );
    let bestHref = '';
    let bestScore = -1;

    for (const link of links) {
      const href = resolveHttpUrl(link.getAttribute('href'));
      if (!href) continue;

      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const type = (link.getAttribute('type') || '').toLowerCase();
      const sizes = (link.getAttribute('sizes') || '').toLowerCase();

      let score = 10;
      if (type.includes('svg') || /\.svg(\?|#|$)/i.test(href)) {
        score = 500;
      } else if (sizes === 'any') {
        score = 400;
      } else {
        const sizeMatches = Array.from(sizes.matchAll(/(\d+)x(\d+)/g));
        for (const m of sizeMatches) {
          const area = Number(m[1]) * Number(m[2]);
          if (area > 0) {
            score = Math.max(score, Math.min(399, Math.floor(Math.sqrt(area))));
          }
        }
      }
      if (rel.includes('apple-touch-icon') && score < 120) {
        score = 120;
      }
      if (score > bestScore) {
        bestScore = score;
        bestHref = href;
      }
    }

    return bestHref;
  };

  const title =
    getMetaContent(['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    (document.title || '').trim();
  const description = getMetaContent([
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
    'meta[name="description"]',
  ]);
  const previewImageUrl = resolveHttpUrl(
    getMetaContent([
      'meta[property="og:image:secure_url"]',
      'meta[property="og:image"]',
      'meta[name="twitter:image:src"]',
      'meta[name="twitter:image"]',
    ]),
  );
  const faviconUrl = pickBestFavicon();

  let selectedText = '';
  try {
    selectedText = (window.getSelection?.()?.toString() || '').trim();
  } catch {
    selectedText = '';
  }

  return {
    title,
    description,
    faviconUrl,
    previewImageUrl,
    selectedText,
  };
}

function sanitizeOptionalHttpImageUrl(raw: string | undefined): string {
  if (!raw) return '';
  const safe = validateHttpUrl(raw);
  if (!safe || isPrivateOrLocalHost(safe)) return '';
  return safe;
}

/**
 * Normalizes raw DOM metadata extracted from a tab into safe bookmark fields.
 */
export function normalizeCapturedPageMetadata(
  raw: RawDomMetadata | undefined | null,
  fallbackUrl: string,
  fallbackTitle: string,
): CapturedPageMetadata {
  const safeUrl = validateHttpUrl(fallbackUrl) ?? fallbackUrl;
  const title = ((raw?.title ?? '').trim() || fallbackTitle.trim() || safeUrl).slice(
    0,
    MAX_TITLE_LENGTH,
  );
  const description = (raw?.description ?? '').trim().slice(0, MAX_DESCRIPTION_LENGTH);
  const selectedText = (raw?.selectedText ?? '').trim().slice(0, MAX_SELECTION_LENGTH);

  const safeFaviconCandidate = sanitizeOptionalHttpImageUrl(raw?.faviconUrl);
  const faviconUrl = sanitizeFaviconUrl(safeFaviconCandidate, safeUrl);
  const previewImageUrl = sanitizeOptionalHttpImageUrl(raw?.previewImageUrl);

  return {
    url: safeUrl,
    title,
    description,
    faviconUrl,
    previewImageUrl,
    selectedText,
  };
}

/**
 * Reads page metadata locally from the active tab's DOM without any network call
 * or server-side proxy. Fails soft on restricted pages (`chrome://`, `about:`, PDFs).
 */
export async function captureActiveTabMetadata(
  tabId: number | undefined,
  fallbackUrl: string,
  fallbackTitle: string,
): Promise<CapturedPageMetadata> {
  const fallback = normalizeCapturedPageMetadata(null, fallbackUrl, fallbackTitle);
  if (
    typeof tabId !== 'number' ||
    tabId < 0 ||
    typeof chrome === 'undefined' ||
    typeof chrome.scripting?.executeScript !== 'function'
  ) {
    return fallback;
  }

  const safeFallbackUrl = validateHttpUrl(fallbackUrl);
  if (!safeFallbackUrl) {
    return fallback;
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractPageMetadataFromDom,
    });
    const raw = results?.[0]?.result as RawDomMetadata | undefined;
    return normalizeCapturedPageMetadata(raw, safeFallbackUrl, fallbackTitle);
  } catch {
    // Restricted pages (chrome://, extension store, PDF viewer, etc.) reject injection.
    return fallback;
  }
}
