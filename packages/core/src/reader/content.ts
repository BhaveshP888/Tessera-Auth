import type { ReaderContent } from '@tessera/schemas';

const MAX_READER_TEXT_LENGTH = 200_000;
const MAX_READER_PARAGRAPHS = 2_000;
const MAX_PARAGRAPH_LENGTH = 16_384;
const DEFAULT_CAPTURE_TIMEOUT_MS = 10_000;
const DEFAULT_CAPTURE_MAX_BYTES = 750_000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function readHtmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(tag)) !== null) {
    const name = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(value).trim();
  }
  return attrs;
}

export function htmlToPlainText(html: string): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|canvas|iframe|object|embed)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(script|style|noscript|svg|template|canvas|iframe|object|embed)\b[^>]*\/?>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|td|th|section|article|main|header|footer|aside|nav|figure|figcaption|table)>/gi, '\n')
    .replace(/<(p|div|li|h[1-6]|blockquote|pre|tr|section|article|main|header|footer|aside|nav|figure|figcaption)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(withoutNoise);
  return decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n\n');
}

function findMetaContent(html: string, keys: string[]): string | undefined {
  const metaPattern = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaPattern.exec(html)) !== null) {
    const attrs = readHtmlAttributes(match[0]);
    const identifier = (attrs['property'] || attrs['name'] || attrs['itemprop'] || '').toLowerCase();
    if (identifier && keys.includes(identifier) && attrs['content']) {
      return attrs['content'];
    }
  }
  return undefined;
}

function extractTagText(html: string, tagName: string): string | undefined {
  const regex = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = regex.exec(html);
  if (!match) return undefined;
  const plain = htmlToPlainText(match[1] || '');
  return plain || decodeHtmlEntities(match[1] || '').replace(/<[^>]+>/g, ' ').trim() || undefined;
}

function extractMainRegion(html: string): string {
  // Prefer the largest <article> block, then <main>, then the full document.
  const articles = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[0]);
  if (articles.length > 0) {
    return articles.sort((a, b) => b.length - a.length)[0]!;
  }
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (main && main[0].length > 40) {
    return main[0];
  }
  return html;
}

function truncateText(input: string, maxLength: number): string {
  if (input.length <= maxLength) return input;
  return input.slice(0, maxLength);
}

function normalizeParagraphs(plainText: string): string[] {
  const blocks = plainText
    .split(/\n{2,}/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((block) => block.length > 0);

  const merged: string[] = [];
  for (const block of blocks) {
    if (block.length > MAX_PARAGRAPH_LENGTH) {
      let offset = 0;
      while (offset < block.length) {
        merged.push(block.slice(offset, offset + MAX_PARAGRAPH_LENGTH));
        offset += MAX_PARAGRAPH_LENGTH;
      }
    } else {
      merged.push(block);
    }
    if (merged.length >= MAX_READER_PARAGRAPHS) break;
  }
  return merged;
}

export interface ExtractReaderContentOptions {
  now?: Date;
}

/**
 * Extracts readable article text from HTML locally. No network or DOM APIs
 * are required, so it works in browser extension service workers and tests.
 */
export function extractReaderContent(
  html: string,
  pageUrl: string,
  options: ExtractReaderContentOptions = {},
): ReaderContent {
  const rawHtml = typeof html === 'string' ? html : '';
  const now = options.now ?? new Date();
  let hostname = '';
  try {
    const parsed = new URL(pageUrl);
    hostname = parsed.hostname.replace(/^www\./, '');
  } catch {
    hostname = '';
  }

  const documentTitle =
    findMetaContent(rawHtml, ['og:title', 'twitter:title']) ||
    extractTagText(rawHtml, 'title') ||
    extractTagText(rawHtml, 'h1') ||
    hostname ||
    pageUrl;

  const mainHtml = extractMainRegion(rawHtml);
  const mainText = htmlToPlainText(mainHtml);
  const paragraphs = normalizeParagraphs(mainText);
  const text = truncateText(paragraphs.join('\n\n'), MAX_READER_TEXT_LENGTH);
  const finalParagraphs = text === paragraphs.join('\n\n')
    ? paragraphs
    : normalizeParagraphs(text);

  const metaDescription =
    findMetaContent(rawHtml, ['og:description', 'description', 'twitter:description']) || '';
  const excerptSource = metaDescription || finalParagraphs[0] || '';
  const excerpt = truncateText(excerptSource, 280);

  const byline =
    findMetaContent(rawHtml, ['author', 'article:author', 'parsely-author']) || undefined;
  const siteName =
    findMetaContent(rawHtml, ['og:site_name', 'application-name']) ||
    (hostname || undefined);

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;
  const readingMinutes = wordCount > 0 ? Math.max(1, Math.ceil(wordCount / 200)) : 0;

  return {
    title: truncateText(documentTitle.trim(), 512),
    excerpt,
    ...(byline ? { byline: truncateText(byline, 512) } : {}),
    ...(siteName ? { siteName: truncateText(siteName, 512) } : {}),
    text,
    paragraphs: finalParagraphs,
    wordCount,
    readingMinutes,
    capturedAt: now.toISOString(),
  };
}

export interface CapturePageOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: Date;
}

export interface CaptureReaderResult {
  success: boolean;
  readerContent?: ReaderContent;
  statusCode?: number;
  finalUrl?: string;
  contentType?: string;
  error?: string;
}

export function isPrivateOrLocalTarget(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (!host) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      host.startsWith('::ffff:') ||
      host.startsWith('fe80:') ||
      (host.includes(':') && /^f[cd][0-9a-f]{2}:/i.test(host))
    ) {
      return true;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 127 || a === 10 || a === 0) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function safeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function readResponseTextLimited(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    return (await response.text()).slice(0, maxBytes);
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - received;
      const chunk =
        value.byteLength > remaining ? value.subarray(0, remaining) : value;
      text += decoder.decode(chunk, { stream: true });
      received += chunk.byteLength;
      if (chunk.byteLength < value.byteLength) break;
    }
    text += decoder.decode();
    return text;
  } finally {
    if (received >= maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation errors after the size cap is reached.
      }
    }
  }
}

/**
 * Fetches a page directly from its own origin on the user's device and
 * extracts reader content. Never sends the page to a Tessera server.
 */
export async function captureReaderContent(
  pageUrl: string,
  options: CapturePageOptions = {},
): Promise<CaptureReaderResult> {
  const safeUrl = safeHttpUrl(pageUrl);
  if (!safeUrl) {
    return { success: false, error: 'Only http:// and https:// URLs are supported.' };
  }
  if (isPrivateOrLocalTarget(safeUrl)) {
    return { success: false, error: 'Refusing to fetch private or loopback network URLs.' };
  }

  const fetchFn =
    options.fetchFn ??
    (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined);
  if (!fetchFn) {
    return { success: false, error: 'Fetch is not available in this environment.' };
  }

  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS);
  const maxBytes = Math.max(10_000, options.maxBytes ?? DEFAULT_CAPTURE_MAX_BYTES);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetchFn(safeUrl, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1' },
      ...(controller ? { signal: controller.signal } : {}),
    });

    const contentType = response.headers?.get?.('content-type') ?? undefined;
    const finalUrl = response.url || safeUrl;
    const statusCode = response.status;

    if (isPrivateOrLocalTarget(finalUrl)) {
      await response.body?.cancel?.().catch(() => {});
      return {
        success: false,
        statusCode,
        finalUrl,
        error: 'Refusing redirect to a private or loopback network URL.',
      };
    }

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      return {
        success: false,
        statusCode,
        finalUrl,
        ...(contentType ? { contentType } : {}),
        error: `Page returned HTTP ${statusCode}.`,
      };
    }

    if (
      contentType &&
      !/(text\/html|application\/xhtml\+xml|text\/plain|application\/xml|text\/xml)/i.test(contentType)
    ) {
      await response.body?.cancel?.().catch(() => {});
      return {
        success: false,
        statusCode,
        finalUrl,
        contentType,
        error: `Unsupported content type: ${contentType.split(';')[0]}.`,
      };
    }

    const limitedHtml = await readResponseTextLimited(response, maxBytes);
    const isPlainText = contentType ? /^text\/plain/i.test(contentType) : false;
    const htmlForExtraction = isPlainText
      ? `<pre>${limitedHtml.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`
      : limitedHtml;

    const readerContent = extractReaderContent(htmlForExtraction, finalUrl, {
      now: options.now,
    });

    return {
      success: true,
      readerContent,
      statusCode,
      finalUrl,
      ...(contentType ? { contentType } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch page.';
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      success: false,
      error: isAbort ? 'Timed out fetching page.' : message || 'Failed to fetch page.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
