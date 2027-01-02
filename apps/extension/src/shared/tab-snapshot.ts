import {
  FULL_ARCHIVE_LIMITS,
  inlineCssAssetUrls,
  isPrivateOrLocalTarget,
  type AssetFetchResult,
} from '@tessera/core';

export interface RawTabSnapshotResult {
  html: string;
  title: string;
  finalUrl: string;
  stylesheetUrls: string[];
  inlineStyles: string[];
  imageUrls: string[];
}

export interface TabSnapshotCaptureResult {
  success: boolean;
  html?: string;
  title?: string;
  finalUrl?: string;
  truncatedAssets?: number;
  error?: string;
}

/**
 * Self-contained DOM extractor injected via `chrome.scripting.executeScript`.
 * Must NOT reference any outer variables, closures, or module imports.
 */
function extractRawTabSnapshot(): RawTabSnapshotResult {
  const clone = document.documentElement.cloneNode(true) as HTMLElement;

  // Capture accessible CSSOM rules (includes dynamic CSS-in-JS and Tailwind runtime styles).
  const inlineStyles: string[] = [];
  const stylesheetUrls: string[] = [];
  const seenStyles = new Set<string>();

  for (const sheet of Array.from(document.styleSheets)) {
    const href = sheet.href || '';
    try {
      const rules = sheet.cssRules;
      if (rules && rules.length > 0) {
        const text = Array.from(rules)
          .map((r) => r.cssText)
          .join('\n');
        if (text.trim()) {
          inlineStyles.push(text);
          if (href) seenStyles.add(href);
        }
        continue;
      }
    } catch {
      // Cross-origin stylesheet — fetch via extension host permissions below.
    }
    if (href && /^https?:\/\//i.test(href) && !seenStyles.has(href)) {
      seenStyles.add(href);
      stylesheetUrls.push(href);
    }
  }

  // Collect absolute http(s) image URLs for offline inlining.
  const imageSet = new Set<string>();
  for (const img of Array.from(clone.querySelectorAll('img'))) {
    const rawSrc = img.getAttribute('src') || img.getAttribute('data-src') || '';
    if (!rawSrc || rawSrc.startsWith('data:')) continue;
    try {
      const abs = new URL(rawSrc, document.baseURI).toString();
      if (/^https?:\/\//i.test(abs)) {
        img.setAttribute('src', abs);
        imageSet.add(abs);
      }
    } catch {
      // Skip malformed image URLs.
    }
  }

  // Remove live script/frame tags early to shrink IPC payload size.
  for (const el of Array.from(clone.querySelectorAll('script, noscript, iframe, object, embed'))) {
    el.remove();
  }

  return {
    html: `<!DOCTYPE html>\n${clone.outerHTML}`,
    title: document.title || '',
    finalUrl: window.location.href,
    stylesheetUrls,
    inlineStyles,
    imageUrls: Array.from(imageSet),
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchAsDataUrl(
  url: string,
  maxBytes: number,
  deadlineMs: number,
): Promise<AssetFetchResult> {
  if (Date.now() > deadlineMs) return { ok: false };
  if (isPrivateOrLocalTarget(url)) return { ok: false };

  const controller = new AbortController();
  const remaining = Math.max(500, Math.min(FULL_ARCHIVE_LIMITS.ASSET_TIMEOUT_MS, deadlineMs - Date.now()));
  const timer = window.setTimeout(() => controller.abort(), remaining);

  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false };
    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader) {
      const declared = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return { ok: false };
      }
    }
    const contentType = (res.headers.get('content-type') || 'application/octet-stream')
      .split(';')[0]
      ?.trim() || 'application/octet-stream';
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      return { ok: false };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
      return { ok: false };
    }
    return {
      ok: true,
      dataUrl: `data:${contentType};base64,${bytesToBase64(buf)}`,
      byteLength: buf.byteLength,
      contentType,
    };
  } catch {
    return { ok: false };
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchTextAsset(
  url: string,
  maxBytes: number,
  deadlineMs: number,
): Promise<string | null> {
  if (Date.now() > deadlineMs || isPrivateOrLocalTarget(url)) return null;
  const controller = new AbortController();
  const remaining = Math.max(500, Math.min(FULL_ARCHIVE_LIMITS.ASSET_TIMEOUT_MS, deadlineMs - Date.now()));
  const timer = window.setTimeout(() => controller.abort(), remaining);
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > maxBytes) return null;
    return text;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Captures a live browser tab as a self-contained HTML snapshot (clean-room,
 * zero-AGPL): extracts CSSOM + cross-origin stylesheets + images via extension
 * host permissions, respects strict byte/timeout caps, and leaves final XSS
 * sanitization + encryption to LocalStoreEngine.saveFullArchiveHtml().
 */
export async function captureFullPageSnapshotForTab(
  tabId: number,
): Promise<TabSnapshotCaptureResult> {
  if (
    typeof chrome === 'undefined' ||
    typeof chrome.scripting?.executeScript !== 'function'
  ) {
    return { success: false, error: 'Tab scripting permission is unavailable.' };
  }

  let extracted: RawTabSnapshotResult | undefined;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractRawTabSnapshot,
    });
    extracted = results?.[0]?.result as RawTabSnapshotResult | undefined;
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unable to capture this tab.',
    };
  }

  if (!extracted || !extracted.html) {
    return { success: false, error: 'Tab returned an empty snapshot.' };
  }

  const deadlineMs = Date.now() + FULL_ARCHIVE_LIMITS.CAPTURE_BUDGET_MS;
  const cssStats = { truncatedAssets: 0, inlinedBytes: extracted.html.length };
  const fetcher = (url: string, maxBytes: number) => fetchAsDataUrl(url, maxBytes, deadlineMs);

  // Build consolidated inlined stylesheet blocks.
  const collectedCss: string[] = [];
  for (const styleText of extracted.inlineStyles) {
    if (Date.now() > deadlineMs) break;
    const rewritten = await inlineCssAssetUrls(styleText, extracted.finalUrl, fetcher, cssStats);
    collectedCss.push(rewritten);
  }
  for (const sheetUrl of extracted.stylesheetUrls) {
    if (Date.now() > deadlineMs) {
      cssStats.truncatedAssets += 1;
      continue;
    }
    const cssText = await fetchTextAsset(sheetUrl, FULL_ARCHIVE_LIMITS.MAX_ASSET_BYTES, deadlineMs);
    if (!cssText) {
      cssStats.truncatedAssets += 1;
      continue;
    }
    const rewritten = await inlineCssAssetUrls(cssText, sheetUrl, fetcher, cssStats);
    collectedCss.push(rewritten);
  }

  // Inline <img> sources with strict per-asset and total caps.
  let html = extracted.html;
  const uniqueImages = Array.from(new Set(extracted.imageUrls));
  for (const imageUrl of uniqueImages) {
    if (Date.now() > deadlineMs || cssStats.inlinedBytes >= FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES) {
      cssStats.truncatedAssets += 1;
      continue;
    }
    const asset = await fetchAsDataUrl(imageUrl, FULL_ARCHIVE_LIMITS.MAX_ASSET_BYTES, deadlineMs);
    if (
      asset.ok &&
      asset.dataUrl &&
      cssStats.inlinedBytes + asset.dataUrl.length <= FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES
    ) {
      cssStats.inlinedBytes += asset.dataUrl.length;
      html = html.split(`"${imageUrl}"`).join(`"${asset.dataUrl}"`);
    } else {
      cssStats.truncatedAssets += 1;
    }
  }

  if (collectedCss.length > 0) {
    const mergedStyleTag = `<style data-tessera-inlined="1">\n${collectedCss.join('\n')}\n</style>`;
    if (/<\/head\s*>/i.test(html)) {
      html = html.replace(/<\/head\s*>/i, `${mergedStyleTag}\n</head>`);
    } else {
      html = `${mergedStyleTag}\n${html}`;
    }
  }

  return {
    success: true,
    html,
    title: extracted.title,
    finalUrl: extracted.finalUrl,
    truncatedAssets: cssStats.truncatedAssets,
  };
}
