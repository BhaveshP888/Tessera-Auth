import { isPrivateOrLocalHost, sanitizeFaviconUrl } from '../store/engine.js';
import type { BackfillPageMetadata } from './backfill.js';

const MAX_TITLE_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_RAW_HTML_SCAN_BYTES = 1_500_000;
const MAX_CLEANED_HEAD_BYTES = 256 * 1024;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
};

function decodeHtmlEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function parseAttributes(tagContent: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagContent)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    if (!(name in attrs)) {
      attrs[name] = decodeHtmlEntities(rawVal).trim();
    }
  }
  return attrs;
}

function resolveSafeHttpUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return '';
    }
    if (isPrivateOrLocalHost(resolved.toString())) {
      return '';
    }
    return resolved.toString();
  } catch {
    return '';
  }
}

function stripInertNoise(html: string): string {
  // Strip comments/scripts/styles BEFORE capping so heavy SSR/YouTube/Reddit <head> blocks
  // do not push Open Graph tags past the scan limit.
  const rawSlice =
    html.length > MAX_RAW_HTML_SCAN_BYTES ? html.slice(0, MAX_RAW_HTML_SCAN_BYTES) : html;
  const cleaned = rawSlice
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
  return cleaned.length > MAX_CLEANED_HEAD_BYTES
    ? cleaned.slice(0, MAX_CLEANED_HEAD_BYTES)
    : cleaned;
}

/**
 * Pure, zero-dependency HTML metadata extractor that works identically in browsers,
 * MV3 service workers (no DOMParser), and Node/Bun runtimes.
 */
export function parseHtmlMetadata(html: string, baseUrl: string): BackfillPageMetadata {
  const safeBase = (() => {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
    } catch {
      // fall through
    }
    return baseUrl;
  })();

  if (!html) {
    return { url: safeBase, title: '', description: '', faviconUrl: '', previewImageUrl: '' };
  }

  const headCloseIdx = html.search(/<\/head\s*>/i);
  const rawHead = headCloseIdx >= 0 ? html.slice(0, headCloseIdx + 7) : html;
  const cleaned = stripInertNoise(rawHead);

  const metaByKey = new Map<string, string>();
  const metaRegex = /<meta\b([^>]{1,2048})\/?>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(cleaned)) !== null) {
    const attrs = parseAttributes(metaMatch[1] ?? '');
    const content = attrs['content'];
    if (!content) continue;
    const prop = attrs['property']?.toLowerCase();
    const name = attrs['name']?.toLowerCase();
    if (prop && !metaByKey.has(prop)) metaByKey.set(prop, content);
    if (name && !metaByKey.has(name)) metaByKey.set(name, content);
  }

  let bestFavicon = '';
  let bestScore = -1;
  const linkRegex = /<link\b([^>]{1,2048})\/?>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(cleaned)) !== null) {
    const attrs = parseAttributes(linkMatch[1] ?? '');
    const rel = (attrs['rel'] ?? '').toLowerCase();
    if (!rel) continue;
    const isIcon =
      /\bicon\b/.test(rel) ||
      rel.includes('apple-touch-icon') ||
      rel.includes('shortcut icon');
    if (!isIcon) continue;

    const href = resolveSafeHttpUrl(attrs['href'], safeBase);
    if (!href) continue;

    const type = (attrs['type'] ?? '').toLowerCase();
    const sizes = (attrs['sizes'] ?? '').toLowerCase();

    let score = 10;
    if (type.includes('svg') || /\.svg(\?|#|$)/i.test(href)) {
      score = 500;
    } else if (sizes === 'any') {
      score = 400;
    } else {
      for (const m of sizes.matchAll(/(\d+)x(\d+)/g)) {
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
      bestFavicon = href;
    }
  }

  const titleMatch = cleaned.match(/<title\b[^>]*>([\s\S]{0,1024}?)<\/title\s*>/i);
  const docTitle = titleMatch ? decodeHtmlEntities(titleMatch[1] ?? '').replace(/\s+/g, ' ').trim() : '';

  const title = (
    metaByKey.get('og:title') ||
    metaByKey.get('twitter:title') ||
    docTitle
  )
    .trim()
    .slice(0, MAX_TITLE_LENGTH);

  const description = (
    metaByKey.get('og:description') ||
    metaByKey.get('twitter:description') ||
    metaByKey.get('description') ||
    ''
  )
    .trim()
    .slice(0, MAX_DESCRIPTION_LENGTH);

  const rawPreview =
    metaByKey.get('og:image:secure_url') ||
    metaByKey.get('og:image') ||
    metaByKey.get('twitter:image:src') ||
    metaByKey.get('twitter:image') ||
    '';
  const previewImageUrl = resolveSafeHttpUrl(rawPreview, safeBase);
  const faviconUrl = sanitizeFaviconUrl(bestFavicon, safeBase);

  return {
    url: safeBase,
    title,
    description,
    faviconUrl,
    previewImageUrl,
  };
}
