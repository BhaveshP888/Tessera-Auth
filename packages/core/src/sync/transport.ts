import type { SyncDelta } from '@tessera/schemas';

export const DEFAULT_SYNC_CLIENT_VERSION = '2.0.0';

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
}

export interface TransportPullResult {
  success: boolean;
  deltas: SyncDelta[];
  nextCursor: number;
  hasMore?: boolean;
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

      const data = (await res.json().catch(() => ({}))) as {
        startSeq?: number | null;
        endSeq?: number | null;
        latestSeq?: number;
        accepted?: number;
        duplicates?: number;
      };

      return {
        success: true,
        pushedCount: payload.deltas.length,
        ...(data.startSeq !== undefined ? { startSeq: data.startSeq } : {}),
        ...(data.endSeq !== undefined ? { endSeq: data.endSeq } : {}),
        ...(data.latestSeq !== undefined ? { latestSeq: data.latestSeq } : {}),
        ...(data.accepted !== undefined ? { accepted: data.accepted } : {}),
        ...(data.duplicates !== undefined ? { duplicates: data.duplicates } : {}),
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
        body: JSON.stringify({
          deviceId: payload.deviceId,
          sinceCursor: payload.sinceCursor,
          limit: payload.limit,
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

      const data = (await res.json()) as {
        deltas: SyncDelta[];
        nextCursor: number;
        hasMore: boolean;
        resetRequired?: boolean;
        snapshotKey?: string;
        snapshotSeq?: number;
      };

      return {
        success: true,
        deltas: data.deltas || [],
        nextCursor: data.nextCursor ?? payload.sinceCursor,
        hasMore: Boolean(data.hasMore),
        ...(data.resetRequired !== undefined ? { resetRequired: Boolean(data.resetRequired) } : {}),
        ...(data.snapshotKey !== undefined ? { snapshotKey: data.snapshotKey } : {}),
        ...(data.snapshotSeq !== undefined ? { snapshotSeq: data.snapshotSeq } : {}),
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

  private normalizeUrl(url: string): string {
    if (!url) return '';
    return url.trim().replace(/\/+$/, '');
  }
}
