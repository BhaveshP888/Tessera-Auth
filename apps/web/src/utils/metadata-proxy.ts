import {
  defaultMetadataCache,
  fetchHtmlMetadataLocally,
  isPrivateOrLocalHost,
  sanitizeFaviconUrl,
  type BackfillFetchResult,
  type BackfillPageMetadata,
} from '@tessera/core';

export interface HybridMetadataOptions {
  isVault: boolean;
  useProxy: boolean;
  serverUrl?: string | null;
  authToken?: string | null;
  /** Optional callback to refresh an expired access token once on HTTP 401. */
  refreshAuth?: () => Promise<string | null>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

export type HybridMetadataResult = BackfillFetchResult & {
  source?: 'direct' | 'proxy';
  detectedKind?: 'link' | 'image' | 'pdf';
  contentType?: string;
};

function createTimeoutLinkedSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

function validateProxyMetadata(raw: unknown, fallbackUrl: string): BackfillPageMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj['title'] === 'string' ? obj['title'].trim().slice(0, 512) : '';
  const description =
    typeof obj['description'] === 'string' ? obj['description'].trim().slice(0, 1000) : '';
  const rawFavicon = typeof obj['faviconUrl'] === 'string' ? obj['faviconUrl'].trim() : '';
  const rawPreview = typeof obj['previewImageUrl'] === 'string' ? obj['previewImageUrl'].trim() : '';
  const faviconUrl = sanitizeFaviconUrl(rawFavicon, fallbackUrl);
  const previewImageUrl = (() => {
    if (!rawPreview) return '';
    try {
      const parsed = new URL(rawPreview);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      if (isPrivateOrLocalHost(parsed.toString())) return '';
      return parsed.toString();
    } catch {
      return '';
    }
  })();

  return {
    url: fallbackUrl,
    title,
    description,
    faviconUrl,
    previewImageUrl,
  };
}

/**
 * Calls the opt-in stateless `/api/unfurl` proxy (zero retention, no logs).
 * Only called for non-Vault public HTTP(S) URLs when the user explicitly opts in.
 */
export async function fetchMetadataViaProxy(
  rawUrl: string,
  serverUrl: string,
  authToken: string,
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    refreshAuth?: () => Promise<string | null>;
  } = {},
): Promise<HybridMetadataResult> {
  const baseUrl = serverUrl.trim().replace(/\/+$/, '');
  if (!baseUrl || !authToken || isPrivateOrLocalHost(rawUrl)) {
    return { status: 'skipped', reason: 'Proxy skipped' };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const { signal, cleanup } = createTimeoutLinkedSignal(
    options.signal,
    options.timeoutMs ?? 8_000,
  );

  const postOnce = async (token: string): Promise<Response> =>
    fetchImpl(`${baseUrl}/api/unfurl`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ url: rawUrl }),
      signal,
    });

  try {
    let res = await postOnce(authToken);
    if (res.status === 401 && options.refreshAuth && !options.signal?.aborted) {
      const refreshed = await options.refreshAuth().catch(() => null);
      if (refreshed) {
        res = await postOnce(refreshed);
      }
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { errorCode?: unknown; upstreamStatus?: unknown } | null;
      const detail =
        typeof errBody?.upstreamStatus === 'number'
          ? `HTTP ${errBody.upstreamStatus}`
          : typeof errBody?.errorCode === 'string' && errBody.errorCode
            ? `HTTP ${res.status} (${errBody.errorCode})`
            : `HTTP ${res.status}`;
      return {
        status: 'failed',
        reason: `Proxy returned ${detail}`,
        isCorsOrNetwork: false,
      };
    }

    const body = (await res.json().catch(() => null)) as {
      metadata?: unknown;
      detectedKind?: unknown;
      contentType?: unknown;
    } | null;
    const metadata = validateProxyMetadata(body?.metadata, rawUrl);
    if (!metadata) {
      return { status: 'failed', reason: 'Invalid proxy metadata response' };
    }
    const detectedKind =
      body?.detectedKind === 'pdf' || body?.detectedKind === 'image' || body?.detectedKind === 'link'
        ? body.detectedKind
        : undefined;
    const contentType = typeof body?.contentType === 'string' ? body.contentType : undefined;
    return {
      status: 'ok',
      metadata,
      source: 'proxy',
      ...(detectedKind ? { detectedKind } : {}),
      ...(contentType ? { contentType } : {}),
    };
  } catch (err: unknown) {
    if (options.signal?.aborted) {
      return { status: 'skipped', reason: 'Cancelled' };
    }
    return {
      status: 'failed',
      reason: err instanceof Error ? err.message : 'Proxy fetch failed',
      isCorsOrNetwork: true,
    };
  } finally {
    cleanup();
  }
}

function mergeMetadata(
  primary: BackfillPageMetadata,
  secondary: BackfillPageMetadata,
): BackfillPageMetadata {
  return {
    url: primary.url || secondary.url,
    title: primary.title || secondary.title,
    description: primary.description || secondary.description,
    faviconUrl: primary.faviconUrl || secondary.faviconUrl,
    previewImageUrl: primary.previewImageUrl || secondary.previewImageUrl,
  };
}

/**
 * Hybrid metadata fetcher:
 * 1. Always attempts direct-from-browser fetch first (pure zero-knowledge).
 * 2. Never uses the proxy for Private Vault items or local/private hosts.
 * 3. Only falls back to the stateless `/api/unfurl` proxy when opted in & authenticated.
 */
export async function fetchMetadataHybrid(
  rawUrl: string,
  options: HybridMetadataOptions,
): Promise<HybridMetadataResult> {
  const direct = await fetchHtmlMetadataLocally(rawUrl, {
    timeoutMs: options.timeoutMs ?? 4_500,
    signal: options.signal,
    fetchFn: options.fetchFn,
    skipCacheRead: options.isVault,
    skipCacheWrite: options.isVault,
  });

  const canUseProxy =
    !options.isVault &&
    options.useProxy &&
    Boolean(options.serverUrl?.trim()) &&
    Boolean(options.authToken?.trim()) &&
    !isPrivateOrLocalHost(rawUrl);

  if (direct.status === 'ok') {
    const hasCoreMeta =
      Boolean(direct.metadata.description) && Boolean(direct.metadata.previewImageUrl);
    if (hasCoreMeta || !canUseProxy) {
      return { ...direct, source: 'direct' };
    }
  } else if (direct.status === 'skipped' || !canUseProxy) {
    return direct;
  }

  const proxied = await fetchMetadataViaProxy(
    rawUrl,
    options.serverUrl!,
    options.authToken!,
    {
      timeoutMs: 8_000,
      signal: options.signal,
      fetchFn: options.fetchFn,
      refreshAuth: options.refreshAuth,
    },
  );

  if (proxied.status !== 'ok') {
    return direct.status === 'ok' ? { ...direct, source: 'direct' } : proxied;
  }

  const merged =
    direct.status === 'ok' ? mergeMetadata(direct.metadata, proxied.metadata) : proxied.metadata;

  if (merged.description || merged.previewImageUrl || merged.faviconUrl) {
    defaultMetadataCache.setHit(rawUrl, merged);
  }
  return {
    status: 'ok',
    metadata: merged,
    source: 'proxy',
    ...(proxied.detectedKind ? { detectedKind: proxied.detectedKind } : {}),
    ...(proxied.contentType ? { contentType: proxied.contentType } : {}),
  };
}
