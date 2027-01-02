import { sha256 } from '@noble/hashes/sha256';
import {
  FEED_MAX_EXCERPT_LENGTH,
  FEED_MAX_RAW_ITEMS_PER_PARSE,
  FEED_MAX_XML_BYTES,
  type CachedFeedItem,
} from '@tessera/schemas';
import { uint8ArrayToHex } from '../crypto/index.js';

const encoder = new TextEncoder();

export interface ParsedFeed {
  format: 'rss' | 'atom' | 'rdf';
  title: string;
  siteUrl: string;
  items: CachedFeedItem[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

const DTD_ENTITY_RE = /<!\s*(?:ENTITY|DOCTYPE)\b/i;
const CDATA_RE = /^<!\[CDATA\[([\s\S]*?)\]\]>$/;
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g;

function decodeXmlEntitiesOnce(raw: string): string {
  return raw.replace(ENTITY_RE, (match, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = Number.parseInt(code.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  const cdataParts: string[] = [];
  if (CDATA_RE.test(trimmed)) {
    return trimmed.replace(CDATA_RE, '$1');
  }
  if (trimmed.includes('<![CDATA[')) {
    let cursor = 0;
    while (cursor < trimmed.length) {
      const start = trimmed.indexOf('<![CDATA[', cursor);
      if (start < 0) {
        cdataParts.push(decodeXmlEntitiesOnce(trimmed.slice(cursor)));
        break;
      }
      if (start > cursor) {
        cdataParts.push(decodeXmlEntitiesOnce(trimmed.slice(cursor, start)));
      }
      const end = trimmed.indexOf(']]>', start + 9);
      if (end < 0) {
        cdataParts.push(trimmed.slice(start + 9));
        break;
      }
      cdataParts.push(trimmed.slice(start + 9, end));
      cursor = end + 3;
    }
    return cdataParts.join('');
  }
  return decodeXmlEntitiesOnce(trimmed);
}

function stripHtmlToPlainText(raw: string, maxLen: number): string {
  if (!raw) return '';
  const withoutScripts = raw
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const withoutTags = withoutScripts.replace(/<[^>]+>/g, ' ');
  const decoded = decodeXmlEntitiesOnce(withoutTags);
  const collapsed = decoded.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function safeHttpUrl(raw: string, baseUrl?: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return '';
  try {
    const parsed = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function parseIsoDate(raw: string | undefined, fallbackIso: string): string {
  if (!raw) return fallbackIso;
  const trimmed = raw.trim();
  if (!trimmed) return fallbackIso;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms) || ms <= 0) return fallbackIso;
  // Clamp wildly future timestamps to fallback so bogus dates never pin an item forever.
  if (ms > Date.now() + 86_400_000) return fallbackIso;
  return new Date(ms).toISOString();
}

const TAG_BLOCK_RE_CACHE = new Map<string, RegExp>();
const FIRST_TAG_RE_CACHE = new Map<string, RegExp>();
const ATTR_RE_CACHE = new Map<string, RegExp>();

/**
 * Extracts raw inner XML for all occurrences of a tag name (ignoring namespace prefix optionally).
 */
function extractTagBlocks(xml: string, tagName: string, limit = FEED_MAX_RAW_ITEMS_PER_PARSE): string[] {
  let re = TAG_BLOCK_RE_CACHE.get(tagName);
  if (!re) {
    re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}\\s*>`, 'gi');
    TAG_BLOCK_RE_CACHE.set(tagName, re);
  }
  re.lastIndex = 0;
  const results: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null && results.length < limit) {
    if (match[1] !== undefined) results.push(match[1]);
  }
  return results;
}

function extractFirstTagText(block: string, tagNames: string[]): string {
  for (const name of tagNames) {
    let re = FIRST_TAG_RE_CACHE.get(name);
    if (!re) {
      re = new RegExp(
        `<(?:[a-zA-Z0-9_-]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${name}\\s*>`,
        'i',
      );
      FIRST_TAG_RE_CACHE.set(name, re);
    }
    const match = re.exec(block);
    if (match?.[1] !== undefined) {
      const value = unwrapCdata(match[1]).trim();
      if (value) return value;
    }
  }
  return '';
}

const TRACKING_PIXEL_URL_RE = /(?:pixel|beacon|spacer|tracker|feedburner\.com\/~r\/|doubleclick\.net|googlesyndication)/i;
const IMAGE_URL_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

function getAttr(attrs: string, name: string): string {
  let re = ATTR_RE_CACHE.get(name);
  if (!re) {
    re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    ATTR_RE_CACHE.set(name, re);
  }
  const m = re.exec(attrs);
  return decodeXmlEntitiesOnce(m?.[1] ?? m?.[2] ?? '').trim();
}

function isLikelyTrackingPixel(attrs: string, url: string): boolean {
  if (TRACKING_PIXEL_URL_RE.test(url)) return true;
  const w = Number.parseInt(getAttr(attrs, 'width'), 10);
  const h = Number.parseInt(getAttr(attrs, 'height'), 10);
  if ((Number.isFinite(w) && w > 0 && w <= 4) || (Number.isFinite(h) && h > 0 && h <= 4)) {
    return true;
  }
  return false;
}

function extractFeedImageUrl(
  block: string,
  rawHtmlFields: string[],
  baseUrl?: string,
): string {
  // 1. <media:content url="..." medium="image" | type="image/*" />
  const mediaContentRe = /<(?:[a-zA-Z0-9_-]+:)?content\b([^>]*)\/?>(?:<\/(?:[a-zA-Z0-9_-]+:)?content>)?/gi;
  let match: RegExpExecArray | null;
  while ((match = mediaContentRe.exec(block)) !== null) {
    const attrs = match[1] ?? '';
    const url = safeHttpUrl(getAttr(attrs, 'url'), baseUrl);
    if (!url || isLikelyTrackingPixel(attrs, url)) continue;
    const medium = getAttr(attrs, 'medium').toLowerCase();
    const type = getAttr(attrs, 'type').toLowerCase();
    if (medium === 'image' || type.startsWith('image/') || IMAGE_URL_EXT_RE.test(url)) {
      return url;
    }
  }

  // 2. <media:thumbnail url="..." />
  const mediaThumbRe = /<(?:[a-zA-Z0-9_-]+:)?thumbnail\b([^>]*)\/?>(?:<\/(?:[a-zA-Z0-9_-]+:)?thumbnail>)?/gi;
  while ((match = mediaThumbRe.exec(block)) !== null) {
    const attrs = match[1] ?? '';
    const url = safeHttpUrl(getAttr(attrs, 'url'), baseUrl);
    if (url && !isLikelyTrackingPixel(attrs, url)) return url;
  }

  // 3. <enclosure url="..." type="image/*" />
  const enclosureRe = /<enclosure\b([^>]*)\/?>(?:<\/enclosure>)?/gi;
  while ((match = enclosureRe.exec(block)) !== null) {
    const attrs = match[1] ?? '';
    const type = getAttr(attrs, 'type').toLowerCase();
    const url = safeHttpUrl(getAttr(attrs, 'url'), baseUrl);
    if (!url || isLikelyTrackingPixel(attrs, url)) continue;
    if (type.startsWith('image/') || IMAGE_URL_EXT_RE.test(url)) {
      return url;
    }
  }

  // 4. First non-tracker <img src="..."> inside description/content HTML (decoded once)
  const imgRe = /<img\b([^>]*)>/gi;
  for (const field of rawHtmlFields) {
    if (!field) continue;
    const html = field.includes('&lt;img') ? decodeXmlEntitiesOnce(field) : field;
    while ((match = imgRe.exec(html)) !== null) {
      const attrs = match[1] ?? '';
      const rawSrc = getAttr(attrs, 'src') || getAttr(attrs, 'data-src');
      const url = safeHttpUrl(rawSrc, baseUrl);
      if (url && !isLikelyTrackingPixel(attrs, url)) return url;
    }
  }

  return '';
}

function extractAtomLink(block: string): string {
  const linkRe = /<link\b([^>]*)\/?>(?:<\/link>)?/gi;
  let fallback = '';
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(block)) !== null) {
    const attrs = match[1] ?? '';
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const href = decodeXmlEntitiesOnce(hrefMatch?.[1] ?? hrefMatch?.[2] ?? '').trim();
    if (!href) continue;
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? 'alternate').trim().toLowerCase();
    if (rel === 'alternate' || !rel) return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function extractAtomAuthor(block: string): string {
  const authorBlock = extractTagBlocks(block, 'author', 1)[0];
  if (authorBlock) {
    const name = extractFirstTagText(authorBlock, ['name']);
    if (name) return stripHtmlToPlainText(name, 128);
  }
  const dcCreator = extractFirstTagText(block, ['creator']);
  return dcCreator ? stripHtmlToPlainText(dcCreator, 128) : '';
}

export function computeFeedEntryKey(feedId: string, guidOrId: string, url: string): string {
  const canonical = (guidOrId.trim() || url.trim()).toLowerCase();
  const digest = sha256(encoder.encode(`tessera-rss-entry:${feedId}\0${canonical}`));
  return uint8ArrayToHex(digest).slice(0, 24);
}

/**
 * Pure, dependency-free, XXE-safe parser for RSS 2.0, Atom 1.0, and RSS 1.0 / RDF feeds.
 */
export function parseFeedXml(
  xml: string,
  feedId: string,
  options: { baseUrl?: string; nowIso?: string } = {},
): ParsedFeed {
  if (!xml || typeof xml !== 'string') {
    throw new Error('Empty feed response.');
  }
  if (
    xml.length > FEED_MAX_XML_BYTES ||
    (xml.length * 3 > FEED_MAX_XML_BYTES && encoder.encode(xml).byteLength > FEED_MAX_XML_BYTES)
  ) {
    throw new Error('Feed exceeds the 1.5 MB size limit.');
  }
  if (DTD_ENTITY_RE.test(xml)) {
    throw new Error('Feed rejected: DTD and XML ENTITY declarations are not permitted.');
  }

  const fetchedAt = options.nowIso ?? new Date().toISOString();
  const sanitizedXml = xml.replace(/<!--[\s\S]*?-->/g, '');

  const isAtom = /<(?:[a-zA-Z0-9_-]+:)?feed\b/i.test(sanitizedXml);
  const isRdf = !isAtom && /<(?:[a-zA-Z0-9_-]+:)?rdf\b/i.test(sanitizedXml);
  const isRss = !isAtom && !isRdf && /<(?:[a-zA-Z0-9_-]+:)?rss\b|<channel\b/i.test(sanitizedXml);

  if (!isAtom && !isRdf && !isRss) {
    throw new Error('Response is not a supported RSS or Atom feed.');
  }

  if (isAtom) {
    const firstEntryIdx = sanitizedXml.search(/<entry\b/i);
    const feedHeader = firstEntryIdx >= 0 ? sanitizedXml.slice(0, firstEntryIdx) : sanitizedXml;
    const feedTitle = stripHtmlToPlainText(extractFirstTagText(feedHeader, ['title']), 128);
    const feedSiteUrl = safeHttpUrl(
      extractAtomLink(feedHeader),
      options.baseUrl,
    );
    const entries = extractTagBlocks(sanitizedXml, 'entry', FEED_MAX_RAW_ITEMS_PER_PARSE);
    const items: CachedFeedItem[] = [];
    for (const block of entries) {
      const rawLink = extractAtomLink(block) || extractFirstTagText(block, ['link', 'id']);
      const url = safeHttpUrl(rawLink, feedSiteUrl || options.baseUrl);
      if (!url) continue;
      const rawTitle = extractFirstTagText(block, ['title']);
      const title = stripHtmlToPlainText(rawTitle, 512) || url;
      const rawSummary = extractFirstTagText(block, ['summary', 'content']);
      const imageUrl = extractFeedImageUrl(block, [rawSummary], feedSiteUrl || options.baseUrl);
      const excerpt = stripHtmlToPlainText(rawSummary, FEED_MAX_EXCERPT_LENGTH);
      const author = extractAtomAuthor(block);
      const guid = extractFirstTagText(block, ['id']) || url;
      const publishedAt = parseIsoDate(
        extractFirstTagText(block, ['published', 'updated']),
        fetchedAt,
      );
      items.push({
        entryKey: computeFeedEntryKey(feedId, guid, url),
        feedId,
        title,
        url,
        excerpt,
        ...(imageUrl ? { imageUrl } : {}),
        ...(author ? { author } : {}),
        publishedAt,
        fetchedAt,
      });
    }
    return {
      format: 'atom',
      title: feedTitle || 'Untitled Feed',
      siteUrl: feedSiteUrl,
      items,
    };
  }

  // RSS 2.0 / RSS 1.0 (RDF)
  const firstItemIdx = sanitizedXml.search(/<item\b/i);
  const channelHeader = firstItemIdx >= 0 ? sanitizedXml.slice(0, firstItemIdx) : sanitizedXml;
  const feedTitle = stripHtmlToPlainText(extractFirstTagText(channelHeader, ['title']), 128);
  const feedSiteUrl = safeHttpUrl(
    extractFirstTagText(channelHeader, ['link']) || extractAtomLink(channelHeader),
    options.baseUrl,
  );
  const rawItems = extractTagBlocks(sanitizedXml, 'item', FEED_MAX_RAW_ITEMS_PER_PARSE);
  const items: CachedFeedItem[] = [];
  for (const block of rawItems) {
    const rawLink = extractFirstTagText(block, ['link']) || extractAtomLink(block) || extractFirstTagText(block, ['guid']);
    const url = safeHttpUrl(rawLink, feedSiteUrl || options.baseUrl);
    if (!url) continue;
    const rawTitle = extractFirstTagText(block, ['title']);
    const title = stripHtmlToPlainText(rawTitle, 512) || url;
    const rawDescOnly = extractFirstTagText(block, ['description']);
    const rawEncoded = extractFirstTagText(block, ['encoded']);
    const rawDesc = rawDescOnly || rawEncoded || extractFirstTagText(block, ['summary', 'content']);
    const imageUrl = extractFeedImageUrl(
      block,
      rawDescOnly ? [rawDescOnly, rawEncoded] : [rawDesc],
      feedSiteUrl || options.baseUrl,
    );
    const excerpt = stripHtmlToPlainText(rawDesc, FEED_MAX_EXCERPT_LENGTH);
    const authorRaw = extractFirstTagText(block, ['author', 'creator']);
    const author = stripHtmlToPlainText(authorRaw, 128);
    const guid = extractFirstTagText(block, ['guid']) || url;
    const publishedAt = parseIsoDate(
      extractFirstTagText(block, ['pubDate', 'date', 'published', 'updated']),
      fetchedAt,
    );
    items.push({
      entryKey: computeFeedEntryKey(feedId, guid, url),
      feedId,
      title,
      url,
      excerpt,
      ...(imageUrl ? { imageUrl } : {}),
      ...(author ? { author } : {}),
      publishedAt,
      fetchedAt,
    });
  }

  return {
    format: isRdf ? 'rdf' : 'rss',
    title: feedTitle || 'Untitled Feed',
    siteUrl: feedSiteUrl,
    items,
  };
}
