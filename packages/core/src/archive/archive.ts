import type {
  ArchiveSnapshot,
  LinkHealth,
  LinkHealthStatus,
  ReaderContent,
} from '@tessera/schemas';
import {
  captureReaderContent,
  isPrivateOrLocalTarget,
  type CapturePageOptions,
} from '../reader/content.js';

export interface CreateArchiveSnapshotOptions {
  finalUrl?: string;
  statusCode?: number;
  contentType?: string;
  archivedAt?: Date;
}

export function createArchiveSnapshotFromReader(
  reader: ReaderContent,
  options: CreateArchiveSnapshotOptions = {},
): ArchiveSnapshot {
  return {
    archivedAt: (options.archivedAt ?? new Date()).toISOString(),
    finalUrl: options.finalUrl ?? '',
    ...(options.statusCode !== undefined ? { statusCode: options.statusCode } : {}),
    ...(options.contentType ? { contentType: options.contentType } : {}),
    title: reader.title,
    excerpt: reader.excerpt,
    // Avoid duplicating full article body across both `text` and `paragraphs`.
    text: reader.paragraphs.length > 0 ? '' : reader.text,
    paragraphs: reader.paragraphs,
    wordCount: reader.wordCount,
    readingMinutes: reader.readingMinutes,
  };
}

export interface LinkHealthCheckOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
}

export interface LinkHealthCheckResult {
  linkHealth: LinkHealth;
  finalUrl?: string;
  statusCode?: number;
  contentType?: string;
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

function normalizeUrlShape(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${path}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl;
  }
}

function statusToHealthStatus(
  statusCode: number,
  redirected: boolean,
  finalUrl: string,
  requestedUrl: string,
): LinkHealthStatus {
  if (statusCode >= 200 && statusCode < 300) {
    if (redirected || normalizeUrlShape(finalUrl) !== normalizeUrlShape(requestedUrl)) {
      return 'redirect';
    }
    return 'ok';
  }
  if (statusCode >= 300 && statusCode < 400) {
    return 'redirect';
  }
  if (statusCode >= 400 && statusCode < 500) {
    return 'broken';
  }
  if (statusCode >= 500) {
    return 'unreachable';
  }
  return 'unknown';
}

/**
 * Checks a bookmark URL locally by contacting the target origin directly.
 * No Tessera proxy or third-party link-checking service is involved.
 */
export async function checkLinkHealth(
  url: string,
  options: LinkHealthCheckOptions = {},
): Promise<LinkHealthCheckResult> {
  const safeUrl = safeHttpUrl(url);
  const now = options.now ?? new Date();
  if (!safeUrl) {
    return {
      linkHealth: {
        status: 'broken',
        checkedAt: now.toISOString(),
        error: 'Only http:// and https:// URLs are supported.',
        consecutiveFailures: 0,
      },
    };
  }
  if (isPrivateOrLocalTarget(safeUrl)) {
    return {
      linkHealth: {
        status: 'unreachable',
        checkedAt: now.toISOString(),
        error: 'Refusing to check private or loopback network URLs.',
        consecutiveFailures: 0,
      },
    };
  }

  const fetchFn =
    options.fetchFn ??
    (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined);
  if (!fetchFn) {
    return {
      linkHealth: {
        status: 'unreachable',
        checkedAt: now.toISOString(),
        error: 'Fetch is not available in this environment.',
        consecutiveFailures: 0,
      },
    };
  }

  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 10_000);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  const request = async (method: 'HEAD' | 'GET'): Promise<Response> =>
    fetchFn(safeUrl, {
      method,
      redirect: 'follow',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(method === 'GET'
        ? { headers: { Range: 'bytes=0-1023', Accept: 'text/html,*/*;q=0.1' } }
        : { headers: { Accept: '*/*;q=0.1' } }),
      ...(controller ? { signal: controller.signal } : {}),
    });

  try {
    let response = await request('HEAD');
    if (response.status === 405 || response.status === 501) {
      await response.body?.cancel?.().catch(() => {});
      response = await request('GET');
    }

    const finalUrl = response.url || safeUrl;
    if (isPrivateOrLocalTarget(finalUrl)) {
      await response.body?.cancel?.().catch(() => {});
      return {
        linkHealth: {
          status: 'unreachable',
          checkedAt: now.toISOString(),
          error: 'Refusing redirect to a private or loopback network URL.',
          consecutiveFailures: 0,
        },
      };
    }
    await response.body?.cancel?.().catch(() => {});
    const statusCode = response.status;
    const contentType = response.headers?.get?.('content-type') ?? undefined;
    const status = statusToHealthStatus(
      statusCode,
      Boolean(response.redirected),
      finalUrl,
      safeUrl,
    );

    return {
      linkHealth: {
        status,
        statusCode,
        finalUrl,
        checkedAt: now.toISOString(),
        consecutiveFailures: 0,
      },
      finalUrl,
      statusCode,
      ...(contentType ? { contentType } : {}),
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const message = isAbort
      ? 'Timed out checking link.'
      : err instanceof Error
        ? err.message
        : 'Failed to check link.';
    return {
      linkHealth: {
        status: 'unreachable',
        checkedAt: now.toISOString(),
        error: message.slice(0, 512),
        consecutiveFailures: 0,
      },
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function applyLinkHealthResult(
  previous: LinkHealth | undefined,
  result: LinkHealth,
): LinkHealth {
  const isHealthy = result.status === 'ok' || result.status === 'redirect';
  const consecutiveFailures = isHealthy ? 0 : (previous?.consecutiveFailures ?? 0) + 1;
  return {
    ...result,
    consecutiveFailures,
  };
}

export interface ArchiveBookmarkResult {
  success: boolean;
  readerContent?: ReaderContent;
  archiveSnapshot?: ArchiveSnapshot;
  statusCode?: number;
  finalUrl?: string;
  contentType?: string;
  error?: string;
}

export async function captureArchiveForUrl(
  url: string,
  options: CapturePageOptions = {},
): Promise<ArchiveBookmarkResult> {
  const capture = await captureReaderContent(url, options);
  if (!capture.success || !capture.readerContent) {
    return {
      success: false,
      ...(capture.statusCode !== undefined ? { statusCode: capture.statusCode } : {}),
      ...(capture.finalUrl ? { finalUrl: capture.finalUrl } : {}),
      ...(capture.contentType ? { contentType: capture.contentType } : {}),
      error: capture.error ?? 'Failed to capture page.',
    };
  }

  const archiveSnapshot = createArchiveSnapshotFromReader(capture.readerContent, {
    finalUrl: capture.finalUrl ?? url,
    statusCode: capture.statusCode,
    contentType: capture.contentType,
    archivedAt: options.now,
  });

  return {
    success: true,
    readerContent: capture.readerContent,
    archiveSnapshot,
    statusCode: capture.statusCode,
    finalUrl: capture.finalUrl,
    ...(capture.contentType ? { contentType: capture.contentType } : {}),
  };
}
