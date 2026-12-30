import type { SyncDelta } from '@tessera/schemas';

export const DEFAULT_SYNC_CLIENT_VERSION = '2.0.0';
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;

function createTimeoutSignal(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

export interface TransportPushPayload {
  deviceId: string;
  clientCursor: number;
  deltas: SyncDelta[];
}

export interface TransportPushResult {
  success: boolean;
  pushedCount: number;
  startSeq?: number | null;
  endSeq?: number | null;
  latestSeq?: number;
  accepted?: number;
  duplicates?: number;
  statusCode?: number;
  retryAfterMs?: number;
  error?: string;
}

export interface TransportPullPayload {
  deviceId: string;
  sinceCursor: number;
  limit: number;
  bypassCache?: boolean;
}

export interface TransportPullResult {
  success: boolean;
  deltas: SyncDelta[];
  nextCursor: number;
  hasMore?: boolean;
  latestSeq?: number;
  resetRequired?: boolean;
  snapshotKey?: string;
  snapshotSeq?: number;
  statusCode?: number;
  retryAfterMs?: number;
  error?: string;
}

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, targetMs - nowMs);
  }
  return undefined;
}

/**
 * SyncTransport is a polymorphic adapter seam for synchronizing deltas across
 * diverse storage backends (Relay Server, Cloud Gist, WebDAV, local files).
 */
export interface SyncTransport {
  readonly name: string;
  push(payload: TransportPushPayload): Promise<TransportPushResult>;
  pull(payload: TransportPullPayload): Promise<TransportPullResult>;
}

/**
 * HTTP Relay adapter that communicates with Tessera's Cloud Sync Relay server.
 */
export class RelayHttpTransport implements SyncTransport {
  public readonly name = 'RelayHttp';
  private baseUrl: string;
  private fetchFn: typeof fetch;
  private authToken: string | null = null;
  private clientVersion: string;

  constructor(
    serverUrl: string,
    customFetch?: typeof fetch,
    clientVersion = DEFAULT_SYNC_CLIENT_VERSION,
  ) {
    this.baseUrl = this.normalizeUrl(serverUrl);
    this.fetchFn = customFetch || globalThis.fetch;
    this.clientVersion = clientVersion;
  }

  public setServerUrl(url: string): void {
    this.baseUrl = this.normalizeUrl(url);
  }

  public getServerUrl(): string {
    return this.baseUrl;
  }

  public setAuthToken(token: string | null): void {
    this.authToken = token;
  }

  public getAuthToken(): string | null {
    return this.authToken;
  }

  public setClientVersion(version: string): void {
    if (version.trim()) {
      this.clientVersion = version.trim();
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Client-Version': this.clientVersion,
    };
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  public async push(payload: TransportPushPayload): Promise<TransportPushResult> {
    if (payload.deltas.length === 0) {
      return { success: true, pushedCount: 0 };
    }
    if (!this.baseUrl) {
      return { success: false, pushedCount: 0, error: 'Server URL not configured' };
    }

    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/sync/push`, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal: createTimeoutSignal(),
        body: JSON.stringify({
          deviceId: payload.deviceId,
          clientCursor: payload.clientCursor,
          deltas: payload.deltas,
        }),
      });

      if (!res.ok) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
        const errorText = await res.text().catch(() => '');
        return {
          success: false,
          pushedCount: 0,
          statusCode: res.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          error: `Relay returned ${res.status}: ${errorText}`,
        };
      }

      let raw: unknown;
      try {
        raw = await res.json();
      } catch {
        return {
          success: false,
          pushedCount: 0,
          statusCode: res.status,
          error: 'Invalid JSON response from sync push endpoint',
        };
      }

      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
          success: false,
          pushedCount: 0,
          statusCode: res.status,
          error: 'Malformed sync push response payload',
        };
      }

      const data = raw as {
        success?: unknown;
        ok?: unknown;
        startSeq?: unknown;
        endSeq?: unknown;
        latestSeq?: unknown;
        accepted?: unknown;
        duplicates?: unknown;
        globalCursor?: unknown;
        acceptedCount?: unknown;
      };
      const hasKnownField =
        data.accepted !== undefined ||
        data.duplicates !== undefined ||
        data.latestSeq !== undefined ||
        data.endSeq !== undefined ||
        data.startSeq !== undefined ||
        data.globalCursor !== undefined ||
        data.acceptedCount !== undefined ||
        typeof data.success === 'boolean' ||
        typeof data.ok === 'boolean';
      if (!hasKnownField) {
        return {
          success: false,
          pushedCount: 0,
          statusCode: res.status,
          error: 'Sync push response missing expected sequence fields',
        };
      }
      if (data.success === false || data.ok === false) {
        return {
          success: false,
          pushedCount: 0,
          statusCode: res.status,
          error: 'Sync push endpoint reported failure',
        };
      }

      return {
        success: true,
        pushedCount: payload.deltas.length,
        ...(typeof data.startSeq === 'number' || data.startSeq === null
          ? { startSeq: data.startSeq }
          : {}),
        ...(typeof data.endSeq === 'number' || data.endSeq === null ? { endSeq: data.endSeq } : {}),
        ...(typeof data.latestSeq === 'number' ? { latestSeq: data.latestSeq } : {}),
        ...(typeof data.accepted === 'number' ? { accepted: data.accepted } : {}),
        ...(typeof data.duplicates === 'number' ? { duplicates: data.duplicates } : {}),
      };
    } catch (err) {
      return {
        success: false,
        pushedCount: 0,
        error: (err as Error).message || 'Network error during push',
      };
    }
  }

  public async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
    if (!this.baseUrl) {
      return { success: false, deltas: [], nextCursor: payload.sinceCursor, error: 'Server URL not configured' };
    }

    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/sync/pull`, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal: createTimeoutSignal(),
        body: JSON.stringify({
          deviceId: payload.deviceId,
          sinceCursor: payload.sinceCursor,
          limit: payload.limit,
          ...(payload.bypassCache ? { bypassCache: true } : {}),
        }),
      });

      if (!res.ok) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
        const errorText = await res.text().catch(() => '');
        return {
          success: false,
          deltas: [],
          nextCursor: payload.sinceCursor,
          statusCode: res.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          error: `Relay returned ${res.status}: ${errorText}`,
        };
      }

      const raw: unknown = await res.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
          success: false,
          deltas: [],
          nextCursor: payload.sinceCursor,
          statusCode: res.status,
          error: 'Malformed sync pull response payload',
        };
      }
      const data = raw as {
        deltas?: unknown;
        nextCursor?: unknown;
        hasMore?: unknown;
        latestSeq?: unknown;
        resetRequired?: unknown;
        snapshotKey?: unknown;
        snapshotSeq?: unknown;
      };
      if (!Array.isArray(data.deltas) || typeof data.nextCursor !== 'number') {
        return {
          success: false,
          deltas: [],
          nextCursor: payload.sinceCursor,
          statusCode: res.status,
          error: 'Sync pull response missing deltas array or numeric nextCursor',
        };
      }

      const rawLatestHeader = res.headers?.get?.('X-Sync-Latest-Seq');
      const parsedHeaderSeq =
        rawLatestHeader && /^\d+$/.test(rawLatestHeader.trim())
          ? Number.parseInt(rawLatestHeader.trim(), 10)
          : undefined;
      const latestSeq =
        parsedHeaderSeq !== undefined && Number.isFinite(parsedHeaderSeq)
          ? parsedHeaderSeq
          : typeof data.latestSeq === 'number' && Number.isFinite(data.latestSeq) && data.latestSeq >= 0
            ? Math.floor(data.latestSeq)
            : undefined;

      return {
        success: true,
        deltas: data.deltas as SyncDelta[],
        nextCursor: data.nextCursor,
        hasMore: Boolean(data.hasMore),
        ...(latestSeq !== undefined ? { latestSeq } : {}),
        ...(data.resetRequired !== undefined ? { resetRequired: Boolean(data.resetRequired) } : {}),
        ...(typeof data.snapshotKey === 'string' ? { snapshotKey: data.snapshotKey } : {}),
        ...(typeof data.snapshotSeq === 'number' ? { snapshotSeq: data.snapshotSeq } : {}),
      };
    } catch (err) {
      return {
        success: false,
        deltas: [],
        nextCursor: payload.sinceCursor,
        error: (err as Error).message || 'Network error during pull',
      };
    }
  }

  public async presignUpload(params: {
    kind?: 'blob' | 'snapshot';
    sha256: string;
    byteLength: number;
    seq?: number;
  }): Promise<{
    success: boolean;
    blobKey?: string;
    uploadUrl?: string;
    requiredHeaders?: Record<string, string>;
    statusCode?: number;
    retryAfterMs?: number;
    error?: string;
  }> {
    if (!this.baseUrl) return { success: false, error: 'Server URL not configured' };
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/blobs/presign-upload`, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal: createTimeoutSignal(),
        body: JSON.stringify({
          kind: params.kind ?? 'blob',
          sha256: params.sha256,
          byteLength: params.byteLength,
          ...(params.seq !== undefined ? { seq: params.seq } : {}),
        }),
      });
      if (!res.ok) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
        return {
          success: false,
          statusCode: res.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          error: await res.text().catch(() => `HTTP ${res.status}`),
        };
      }
      const raw: unknown = await res.json();
      const data = (raw && typeof raw === 'object' ? raw : {}) as {
        blobKey?: unknown;
        uploadUrl?: unknown;
        requiredHeaders?: Record<string, string>;
      };
      if (typeof data.blobKey !== 'string' || typeof data.uploadUrl !== 'string') {
        return {
          success: false,
          statusCode: res.status,
          error: 'Presign upload response missing blobKey or uploadUrl',
        };
      }
      return {
        success: true,
        blobKey: data.blobKey,
        uploadUrl: data.uploadUrl,
        requiredHeaders: data.requiredHeaders,
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Presign upload failed' };
    }
  }

  public async presignDownload(blobKeys: string[]): Promise<{
    success: boolean;
    urls?: Record<string, string>;
    statusCode?: number;
    retryAfterMs?: number;
    error?: string;
  }> {
    if (!this.baseUrl) return { success: false, error: 'Server URL not configured' };
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/blobs/presign-download`, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal: createTimeoutSignal(),
        body: JSON.stringify({ blobKeys }),
      });
      if (!res.ok) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
        return {
          success: false,
          statusCode: res.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          error: await res.text().catch(() => `HTTP ${res.status}`),
        };
      }
      const raw: unknown = await res.json();
      const data = (raw && typeof raw === 'object' ? raw : {}) as { urls?: unknown };
      if (!data.urls || typeof data.urls !== 'object' || Array.isArray(data.urls)) {
        return {
          success: false,
          statusCode: res.status,
          error: 'Presign download response missing urls map',
        };
      }
      return { success: true, urls: data.urls as Record<string, string> };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Presign download failed' };
    }
  }

  public async downloadFromUrl(url: string): Promise<{
    success: boolean;
    body?: string;
    statusCode?: number;
    error?: string;
  }> {
    try {
      const res = await this.fetchFn(url, { method: 'GET', signal: createTimeoutSignal() });
      if (!res.ok) {
        return {
          success: false,
          statusCode: res.status,
          error: `Snapshot download failed with status ${res.status}`,
        };
      }
      return { success: true, body: await res.text() };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Snapshot download failed' };
    }
  }

  public async checkpoint(params: {
    snapshotKey: string;
    snapshotSeq: number;
  }): Promise<{
    success: boolean;
    minRetainedSeq?: number;
    prunedCount?: number;
    statusCode?: number;
    retryAfterMs?: number;
    error?: string;
  }> {
    if (!this.baseUrl) return { success: false, error: 'Server URL not configured' };
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/sync/checkpoint`, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal: createTimeoutSignal(),
        body: JSON.stringify(params),
      });
      if (!res.ok) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
        return {
          success: false,
          statusCode: res.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          error: await res.text().catch(() => `HTTP ${res.status}`),
        };
      }
      const raw: unknown = await res.json();
      const data = (raw && typeof raw === 'object' ? raw : {}) as {
        minRetainedSeq?: unknown;
        prunedCount?: unknown;
      };
      if (typeof data.minRetainedSeq !== 'number' || typeof data.prunedCount !== 'number') {
        return {
          success: false,
          statusCode: res.status,
          error: 'Checkpoint response missing numeric minRetainedSeq or prunedCount',
        };
      }
      return {
        success: true,
        minRetainedSeq: data.minRetainedSeq,
        prunedCount: data.prunedCount,
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Checkpoint failed' };
    }
  }

  private normalizeUrl(url: string): string {
    if (!url) return '';
    return url.trim().replace(/\/+$/, '');
  }
}
