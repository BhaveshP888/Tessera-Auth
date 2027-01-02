import { isPrivateOrLocalTarget } from '../reader/content.js';
import { FULL_ARCHIVE_LIMITS } from './snapshot-codec.js';

/**
 * Strict CSP injected directly inside every archived HTML snapshot so even
 * downloaded offline copies cannot execute scripts or phone home.
 */
export const SNAPSHOT_VIEWER_CSP =
  "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none';";

export interface SanitizeArchivedHtmlOptions {
  /** Optional title fallback inserted if the snapshot has no <title>. */
  title?: string;
}

export interface SanitizeArchivedHtmlResult {
  html: string;
  byteLength: number;
  truncated: boolean;
}

/**
 * Strips scripts, embedded active frames, inline event handlers, source CSP/refresh
 * meta tags, external prefetch/stylesheet/icon pings, and dangerous URI schemes.
 * Deterministic and DOM-independent so tests and production share identical logic.
 */
export function sanitizeArchivedHtml(
  rawHtml: string,
  options: SanitizeArchivedHtmlOptions = {},
): SanitizeArchivedHtmlResult {
  // Fast-fail severely oversized input before running regex sanitization passes.
  if (rawHtml.length > FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES * 2) {
    return {
      html: '',
      byteLength: rawHtml.length,
      truncated: true,
    };
  }
  let html = rawHtml;

  // 1. Remove active / dangerous container elements completely.
  const blockTags = ['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'applet'];
  for (const tag of blockTags) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    html = html.replace(paired, '');
    // Catch unclosed or self-closing variants.
    const dangling = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    html = html.replace(dangling, '');
  }

  // 2. Remove standalone dangerous tags (<embed>, <base>).
  html = html.replace(/<embed\b[^>]*\/?>/gi, '');
  html = html.replace(/<base\b[^>]*\/?>/gi, '');

  // 3. Remove source CSP & meta-refresh directives that could override our policy or redirect.
  html = html.replace(
    /<meta\b[^>]*http-equiv\s*=\s*(?:"(?:content-security-policy|refresh)"|'(?:content-security-policy|refresh)'|(?:content-security-policy|refresh))[^>]*\/?>/gi,
    '',
  );

  // 4. Remove external network-fetching <link> hints (preload, modulepreload, preconnect, dns-prefetch, prefetch, manifest).
  html = html.replace(/<link\b([^>]*)\/?>/gi, (full, attrs: string) => {
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? '').toLowerCase();
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim().toLowerCase();

    if (
      rel.includes('preload') ||
      rel.includes('modulepreload') ||
      rel.includes('preconnect') ||
      rel.includes('dns-prefetch') ||
      rel.includes('prefetch') ||
      rel.includes('manifest')
    ) {
      return '';
    }
    if (rel.includes('stylesheet') && href && !href.startsWith('data:')) {
      return '';
    }
    if (rel.includes('icon') && href && !href.startsWith('data:')) {
      return '';
    }
    return full;
  });

  // 5. Strip inline event handler attributes (on*), formaction, and dangerous URI schemes inside attributes.
  html = html.replace(/<([a-z][a-z0-9:-]*)\b([^>]*)>/gi, (full, tagName: string, rawAttrs: string) => {
    if (tagName.toLowerCase() === 'meta') return full;

    let attrs = rawAttrs;
    // Strip on* handlers (quoted or unquoted).
    attrs = attrs.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '');
    // Strip formaction attributes.
    attrs = attrs.replace(/\s+formaction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '');
    // Strip ping beacon attributes on <a>.
    attrs = attrs.replace(/\s+ping\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '');

    // Neutralize javascript:, vbscript:, and data:text/html or data:application/xhtml+xml URIs.
    attrs = attrs.replace(
      /\b(href|src|xlink:href|poster|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (attrMatch, attrName: string, dq?: string, sq?: string, uq?: string) => {
        const value = (dq ?? sq ?? uq ?? '').trim();
        const normalized = value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
        if (
          normalized.startsWith('javascript:') ||
          normalized.startsWith('vbscript:') ||
          normalized.startsWith('data:text/html') ||
          normalized.startsWith('data:application/xhtml') ||
          normalized.startsWith('data:text/javascript') ||
          normalized.startsWith('data:application/javascript')
        ) {
          return `${attrName}=""`;
        }
        return attrMatch;
      },
    );

    // Also strip javascript: inside inline style attributes.
    attrs = attrs.replace(
      /\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi,
      (styleMatch, _quoted: string, dq?: string, sq?: string) => {
        const value = dq ?? sq ?? '';
        const cleaned = value.replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html)[^)]*\)/gi, 'none');
        const cleanedExpr = cleaned.replace(/expression\s*\([^)]*\)/gi, 'none');
        return cleanedExpr === value ? styleMatch : `style="${cleanedExpr.replace(/"/g, '&quot;')}"`;
      },
    );

    return `<${tagName}${attrs}>`;
  });

  // 6. Strip dangerous CSS url(javascript:...) / expression(...) inside <style> blocks.
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (_m, attrs: string, css: string) => {
    const safeCss = css
      .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html)[^)]*\)/gi, 'none')
      .replace(/expression\s*\([^)]*\)/gi, 'none');
    return `<style${attrs}>${safeCss}</style>`;
  });

  // 7. Inject strict offline CSP meta tag right after <head> (or wrap fragment).
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${SNAPSHOT_VIEWER_CSP}">`;
  const hasHead = /<head\b[^>]*>/i.test(html);
  if (hasHead) {
    html = html.replace(/<head\b[^>]*>/i, (headTag) => `${headTag}\n${cspMeta}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(
      /<html\b[^>]*>/i,
      (htmlTag) =>
        `${htmlTag}\n<head>\n<meta charset="utf-8">\n${cspMeta}\n${
          options.title ? `<title>${escapeHtmlText(options.title)}</title>\n` : ''
        }</head>`,
    );
  } else {
    html = `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n${cspMeta}\n${
      options.title ? `<title>${escapeHtmlText(options.title)}</title>\n` : ''
    }</head>\n<body>\n${html}\n</body>\n</html>`;
  }

  if (!/^\s*<!doctype\s+/i.test(html)) {
    html = `<!DOCTYPE html>\n${html}`;
  }

  const bytes = new TextEncoder().encode(html);
  if (bytes.byteLength > FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES) {
    return {
      html: '',
      byteLength: bytes.byteLength,
      truncated: true,
    };
  }

  return {
    html,
    byteLength: bytes.byteLength,
    truncated: false,
  };
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface AssetFetchResult {
  ok: boolean;
  dataUrl?: string;
  byteLength?: number;
  contentType?: string;
}

export type SnapshotAssetFetcher = (
  url: string,
  maxBytes: number,
) => Promise<AssetFetchResult>;

export interface InlineCssStats {
  truncatedAssets: number;
  inlinedBytes: number;
}

const FONT_EXT_RE = /\.(?:woff2?|ttf|otf|eot)(?:$|[?#])/i;

function resolveAssetUrl(raw: string, baseUrl: string): string | null {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('#') || cleaned.startsWith('blob:')) {
    return null;
  }
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    if (resolved.username || resolved.password) return null;
    if (isPrivateOrLocalTarget(resolved.toString())) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Rewrites CSS `url(...)` references to inline `data:` URIs while respecting
 * per-asset (1.5 MB), font (300 KB), and total capture byte caps.
 */
export async function inlineCssAssetUrls(
  css: string,
  baseUrl: string,
  fetchAsset: SnapshotAssetFetcher,
  stats: InlineCssStats,
): Promise<string> {
  const matches = Array.from(css.matchAll(/url\(\s*([^)]+?)\s*\)/gi));
  if (matches.length === 0) return css;

  const replacements = new Map<string, string>();
  const uniqueUrls = new Set<string>();
  for (const m of matches) {
    const rawTarget = m[1] ?? '';
    const resolved = resolveAssetUrl(rawTarget, baseUrl);
    if (resolved) uniqueUrls.add(resolved);
  }

  for (const url of uniqueUrls) {
    const isFont = FONT_EXT_RE.test(url);
    const cap = isFont ? FULL_ARCHIVE_LIMITS.MAX_FONT_BYTES : FULL_ARCHIVE_LIMITS.MAX_ASSET_BYTES;
    if (stats.inlinedBytes >= FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES) {
      stats.truncatedAssets += 1;
      replacements.set(url, '');
      continue;
    }
    try {
      const res = await fetchAsset(url, cap);
      if (
        res.ok &&
        res.dataUrl &&
        res.dataUrl.startsWith('data:') &&
        (res.byteLength ?? res.dataUrl.length) <= cap * 1.4 &&
        stats.inlinedBytes + res.dataUrl.length <= FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES
      ) {
        stats.inlinedBytes += res.dataUrl.length;
        replacements.set(url, res.dataUrl);
      } else {
        stats.truncatedAssets += 1;
        replacements.set(url, '');
      }
    } catch {
      stats.truncatedAssets += 1;
      replacements.set(url, '');
    }
  }

  return css.replace(/url\(\s*([^)]+?)\s*\)/gi, (full, rawTarget: string) => {
    const resolved = resolveAssetUrl(rawTarget, baseUrl);
    if (!resolved) return full;
    const dataUrl = replacements.get(resolved);
    if (!dataUrl) return 'none';
    return `url("${dataUrl}")`;
  });
}
