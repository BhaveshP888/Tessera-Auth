import type { Bookmark, UpdateBookmarkInput } from '@tessera/schemas';

import {
  getOriginFaviconUrl,
  isPrivateOrLocalHost,
  sanitizeFaviconUrl,
} from '../store/engine.js';
import { defaultMetadataCache, type MetadataCache } from './cache.js';
import { parseHtmlMetadata } from './html-parser.js';

export const BACKFILL_CONCURRENCY = 3;
export const BACKFILL_TIMEOUT_MS = 8_000;
export const BACKFILL_MAX_HTML_BYTES = 512 * 1024;

const MAX_TITLE_LENGTH = 512;
const MAX_DESCRIPTION_LENGTH = 1000;

export interface BackfillPageMetadata {
  url: string;
  title: string;
  description: string;
  faviconUrl: string;
  previewImageUrl: string;
}

export interface BackfillProgress {
  processed: number;
  total: number;
  updated: number;
  skipped: number;
  failed: number;
  corsOrNetworkFailed: number;
  failureCounts?: Record<string, number>;
  currentHost: string;
  isStopped: boolean;
}

export interface BackfillCandidateSummary {
  missingDescription: boolean;
  missingPreview: boolean;
  missingFavicon: boolean;
}

export type BackfillFetchResult =
  | { status: 'ok'; metadata: BackfillPageMetadata }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string; isCorsOrNetwork?: boolean };

export interface FetchHtmlMetadataOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  parseHtml?: (html: string, baseUrl: string) => BackfillPageMetadata;
  cache?: MetadataCache | null;
  skipCacheRead?: boolean;
  skipCacheWrite?: boolean;
}

export interface RunMetadataBackfillOptions extends FetchHtmlMetadataOptions {
  concurrency?: number;
  /** Optional override fetcher (e.g., opt-in stateless proxy fallback for non-Vault items). */
  fetchMetadata?: (
    url: string,
    options: FetchHtmlMetadataOptions,
  ) => Promise<BackfillFetchResult>;
  applyPatch: (
    bookmark: Bookmark,
    patch: UpdateBookmarkInput,
  ) => Promise<{ success: boolean; error?: string }>;
  onProgress?: (progress: BackfillProgress) => void;
}

function validateSafeHttpUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeOptionalHttpImageUrl(raw: string | undefined): string {
  if (!raw) return '';
  const safe = validateSafeHttpUrl(raw);
  if (!safe || isPrivateOrLocalHost(safe)) return '';
  return safe;
}

function normalizeBackfillMetadata(
  raw: Partial<BackfillPageMetadata> | null | undefined,
  baseUrl: string,
): BackfillPageMetadata {
  const safeUrl = validateSafeHttpUrl(baseUrl) ?? baseUrl;
  const title = (raw?.title ?? '').trim().slice(0, MAX_TITLE_LENGTH);
  const description = (raw?.description ?? '').trim().slice(0, MAX_DESCRIPTION_LENGTH);
  const safeFaviconCandidate = sanitizeOptionalHttpImageUrl(raw?.faviconUrl);
  const faviconUrl = sanitizeFaviconUrl(safeFaviconCandidate, safeUrl);
  const previewImageUrl = sanitizeOptionalHttpImageUrl(raw?.previewImageUrl);

  return {
    url: safeUrl,
    title,
    description,
    faviconUrl,
    previewImageUrl,
  };
}

function isOriginFallbackFavicon(bookmark: Bookmark): boolean {
  const current = bookmark.faviconUrl.trim();
  if (!current) return true;
  const safeUrl = validateSafeHttpUrl(bookmark.url);
  if (!safeUrl) return false;
  const derived = getOriginFaviconUrl(safeUrl);
  return Boolean(derived && current === derived);
}

/**
 * Returns which preview metadata fields are currently missing on a bookmark.
 */
export function getMissingMetadataFields(bookmark: Bookmark): BackfillCandidateSummary {
  return {
    missingDescription: !bookmark.description.trim(),
    missingPreview: !bookmark.previewImageUrl.trim(),
    missingFavicon: isOriginFallbackFavicon(bookmark),
  };
}

/**
 * True when a bookmark is eligible for local metadata backfill:
 * active (not trashed), public http/https URL, and missing at least one preview field.
 */
export function bookmarkNeedsMetadataBackfill(bookmark: Bookmark): boolean {
  if (bookmark.deletedAt) return false;
  if (bookmark.kind === 'note' || bookmark.embeddedImage) return false;
  const safeUrl = validateSafeHttpUrl(bookmark.url);
  if (!safeUrl || isPrivateOrLocalHost(safeUrl)) return false;
  if (bookmark.kind === 'image' && bookmark.previewImageUrl.trim()) return false;
  if (bookmark.kind === 'pdf') return false;

  const missing = getMissingMetadataFields(bookmark);
  return missing.missingDescription || missing.missingPreview || missing.missingFavicon;
}

/**
 * Parses HTML metadata strictly on-device using `DOMParser` (inert document, no scripts run).
 */
export function parseMetadataFromHtmlString(html: string, baseUrl: string): BackfillPageMetadata {
  if (typeof DOMParser === 'undefined') {
    return parseHtmlMetadata(html, baseUrl);
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const getMetaContent = (selectors: string[]): string => {
    for (const selector of selectors) {
      const content = doc.querySelector(selector)?.getAttribute('content')?.trim();
      if (content) return content;
    }
    return '';
  };

  const resolveHttpUrl = (raw: string | null | undefined): string => {
    if (!raw) return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const resolved = new URL(trimmed, baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
        return '';
      }
      return resolved.toString();
    } catch {
      return '';
    }
  };

  let bestFavicon = '';
  let bestScore = -1;
  const iconLinks = Array.from(
    doc.querySelectorAll(
      'link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]',
    ),
  );
  for (const link of iconLinks) {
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

  const title =
    getMetaContent(['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    (doc.title || '').trim();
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

  return normalizeBackfillMetadata(
    {
      title,
      description,
      faviconUrl: bestFavicon,
      previewImageUrl,
    },
    baseUrl,
  );
}

/**
 * Computes a minimal update patch containing ONLY fields that are currently missing.
 * Never overwrites custom titles, existing descriptions, preview images, or explicit favicons.
 */
export function computeBackfillPatch(
  bookmark: Bookmark,
  metadata: BackfillPageMetadata,
): UpdateBookmarkInput | null {
  const patch: UpdateBookmarkInput = {};
  let hasChange = false;

  const missing = getMissingMetadataFields(bookmark);

  if (missing.missingDescription && metadata.description.trim()) {
    patch.description = metadata.description.trim();
    hasChange = true;
  }

  if (missing.missingPreview && metadata.previewImageUrl.trim()) {
    const safePreview = sanitizeOptionalHttpImageUrl(metadata.previewImageUrl);
    if (safePreview) {
      patch.previewImageUrl = safePreview;
      hasChange = true;
    }
  }

  if (missing.missingFavicon && metadata.faviconUrl.trim()) {
    const safeCandidate = sanitizeFaviconUrl(metadata.faviconUrl, bookmark.url);
    if (safeCandidate && safeCandidate !== bookmark.faviconUrl.trim()) {
      patch.faviconUrl = safeCandidate;
      hasChange = true;
    }
  }

  const currentTitle = bookmark.title.trim();
  const isBareTitle = !currentTitle || currentTitle === bookmark.url.trim();
  const fetchedTitle = metadata.title.trim();
  if (isBareTitle && fetchedTitle && fetchedTitle !== bookmark.url.trim()) {
    patch.title = fetchedTitle;
    hasChange = true;
  }

  return hasChange ? patch : null;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - totalBytes;
      if (value.byteLength <= remaining) {
        chunks.push(value);
        totalBytes += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function createLinkedSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const handleParentAbort = (): void => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', handleParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      parentSignal?.removeEventListener('abort', handleParentAbort);
    },
  };
}

/**
 * Fetches page HTML directly from the user's browser with `credentials: 'omit'`
 * (no cookies, no server proxy, skips local/private networks) and parses metadata locally.
 */
export async function fetchHtmlMetadataLocally(
  rawUrl: string,
  options: FetchHtmlMetadataOptions = {},
): Promise<BackfillFetchResult> {
  const safeUrl = validateSafeHttpUrl(rawUrl);
  if (!safeUrl || isPrivateOrLocalHost(safeUrl)) {
    return { status: 'skipped', reason: 'Non-public or invalid URL' };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? BACKFILL_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? BACKFILL_MAX_HTML_BYTES;
  const parseHtml = options.parseHtml ?? parseMetadataFromHtmlString;
  const cache = options.cache === undefined ? defaultMetadataCache : options.cache;

  if (cache && !options.skipCacheRead) {
    const cached = cache.get(safeUrl);
    if (cached) {
      if (cached.status === 'ok') {
        return { status: 'ok', metadata: cached.metadata };
      }
      return { status: 'skipped', reason: cached.reason };
    }
  }

  const { signal, cleanup } = createLinkedSignal(options.signal, timeoutMs);
  try {
    const response = await fetchFn(safeUrl, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      },
      signal,
    });

    const finalUrl = response.url ? validateSafeHttpUrl(response.url) ?? safeUrl : safeUrl;
    if (isPrivateOrLocalHost(finalUrl)) {
      return { status: 'skipped', reason: 'Redirected to a local/private address' };
    }

    if (!response.ok) {
      return { status: 'failed', reason: `HTTP ${response.status}`, isCorsOrNetwork: false };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml+xml')
    ) {
      await response.body?.cancel?.().catch(() => {});
      if (cache && !options.skipCacheWrite) {
        cache.setMiss(safeUrl, 'Non-HTML content');
      }
      return { status: 'skipped', reason: 'Non-HTML content' };
    }

    const html = await readBoundedText(response, maxBytes);
    const metadata = parseHtml(html, finalUrl);
    if (cache && !options.skipCacheWrite) {
      if (metadata.description || metadata.previewImageUrl || metadata.faviconUrl) {
        cache.setHit(safeUrl, metadata);
      } else {
        cache.setMiss(safeUrl, 'No preview metadata found');
      }
    }
    return { status: 'ok', metadata };
  } catch (error: unknown) {
    if (options.signal?.aborted) {
      return { status: 'skipped', reason: 'Cancelled' };
    }
    const isCorsOrNetwork = error instanceof TypeError;
    const message = error instanceof Error ? error.message : 'Request failed';
    return { status: 'failed', reason: message, isCorsOrNetwork };
  } finally {
    cleanup();
  }
}

function safeHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

function classifyFailureBucket(reason: string, isCorsOrNetwork?: boolean): string {
  const httpWithDetail = reason.match(/HTTP\s+(\d{3}(?:\s*\([^)]+\))?)/i);
  if (httpWithDetail?.[1]) return `HTTP ${httpWithDetail[1]}`;
  if (/abort|timeout|timed out/i.test(reason)) return 'Timeout';
  if (isCorsOrNetwork) return 'CORS / network';
  if (/invalid/i.test(reason)) return 'Invalid response';
  if (/apply|not found/i.test(reason)) return 'Save error';
  return 'Other error';
}

/**
 * Runs bounded-concurrency local metadata backfill across candidate bookmarks.
 * Never throws on individual bookmark failures and stops cleanly on `signal.abort()`.
 */
export async function runMetadataBackfill(
  candidates: readonly Bookmark[],
  options: RunMetadataBackfillOptions,
): Promise<BackfillProgress> {
  const concurrency = Math.max(1, Math.min(6, options.concurrency ?? BACKFILL_CONCURRENCY));
  const failureCounts: Record<string, number> = {};
  const progress: BackfillProgress = {
    processed: 0,
    total: candidates.length,
    updated: 0,
    skipped: 0,
    failed: 0,
    corsOrNetworkFailed: 0,
    failureCounts,
    currentHost: '',
    isStopped: false,
  };

  const emitProgress = (): void => {
    options.onProgress?.({ ...progress, failureCounts: { ...failureCounts } });
  };

  if (candidates.length === 0) {
    emitProgress();
    return { ...progress, failureCounts: { ...failureCounts } };
  }

  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < candidates.length) {
      if (options.signal?.aborted) {
        progress.isStopped = true;
        return;
      }

      const current = candidates[nextIndex];
      nextIndex += 1;
      if (!current) continue;

      progress.currentHost = safeHostLabel(current.url);
      emitProgress();

      const fetchItem = options.fetchMetadata ?? fetchHtmlMetadataLocally;
      const result = await fetchItem(current.url, {
        fetchFn: options.fetchFn,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        signal: options.signal,
        parseHtml: options.parseHtml,
        cache: options.cache,
        // Never persist Private Vault URLs or metadata into shared localStorage cache.
        skipCacheRead: options.skipCacheRead || current.isVault,
        skipCacheWrite: options.skipCacheWrite || current.isVault,
      });

      if (options.signal?.aborted) {
        progress.isStopped = true;
        emitProgress();
        return;
      }

      if (result.status === 'skipped') {
        progress.skipped += 1;
      } else if (result.status === 'failed') {
        progress.failed += 1;
        if (result.isCorsOrNetwork) {
          progress.corsOrNetworkFailed += 1;
        }
        const bucket = classifyFailureBucket(result.reason, result.isCorsOrNetwork);
        failureCounts[bucket] = (failureCounts[bucket] ?? 0) + 1;
      } else {
        const patch = computeBackfillPatch(current, result.metadata);
        if (!patch) {
          progress.skipped += 1;
        } else {
          const applied = await options.applyPatch(current, patch);
          if (applied.success) {
            progress.updated += 1;
          } else {
            progress.failed += 1;
            const bucket = classifyFailureBucket(applied.error ?? 'Save error');
            failureCounts[bucket] = (failureCounts[bucket] ?? 0) + 1;
          }
        }
      }

      progress.processed += 1;
      emitProgress();
    }
  };

  const workerCount = Math.min(concurrency, candidates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  progress.currentHost = '';
  if (options.signal?.aborted) {
    progress.isStopped = true;
  }
  emitProgress();
  return { ...progress, failureCounts: { ...failureCounts } };
}
