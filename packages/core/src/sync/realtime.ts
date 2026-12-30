export interface SyncEventStreamOptions {
  getServerUrl: () => string | null;
  getAuthToken: () => string | null;
  getCursor: () => number;
  onSeqAdvanced: (seq: number) => void;
  onAuthExpired?: () => void;
  onConnectionChange?: (isConnected: boolean) => void;
  fetchFn?: typeof fetch;
}

const MIN_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const CONNECT_TIMEOUT_MS = 15_000;
const KEEPALIVE_WATCHDOG_MS = 65_000;
const PERMANENT_STOP_STATUSES = new Set([403, 404, 405, 501]);
const AUTH_RETRY_COOLDOWN_MS = 15_000;

/**
 * Parses SSE `data:` payloads from a single blank-line-delimited event block.
 * Ignores comments (such as `: connected` and `: keepalive`) and malformed JSON.
 */
export function parseSyncSseEventSeq(eventBlock: string): number | null {
  const lines = eventBlock.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as { seq?: unknown };
      if (typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) && parsed.seq >= 0) {
        return Math.floor(parsed.seq);
      }
    } catch {
      // Ignore malformed event payloads so the stream stays alive.
    }
  }
  return null;
}

/**
 * Lightweight streaming SSE subscriber over `fetch()` so Authorization Bearer headers
 * work cross-origin across Chrome, Brave, Firefox/Zen, and MV3 extensions without
 * placing access tokens in query strings.
 */
export class SyncEventStream {
  private readonly options: SyncEventStreamOptions;
  private abortController: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private connected = false;
  private connecting = false;
  private permanentlyHalted = false;
  private authPausedUntilMs = 0;
  private backoffAttempt = 0;

  constructor(options: SyncEventStreamOptions) {
    this.options = options;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.permanentlyHalted = false;
    this.authPausedUntilMs = 0;
    this.backoffAttempt = 0;
    void this.connectLoop();
  }

  public stop(): void {
    this.running = false;
    this.connecting = false;
    this.permanentlyHalted = false;
    this.authPausedUntilMs = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.setConnected(false);
  }

  public reconnectNow(): void {
    if (this.permanentlyHalted) return;
    if (Date.now() < this.authPausedUntilMs) return;
    if (!this.running) {
      this.start();
      return;
    }
    if (this.connected || this.connecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.backoffAttempt = 0;
    void this.connectLoop();
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    this.options.onConnectionChange?.(value);
  }

  private scheduleReconnect(overrideDelayMs?: number): void {
    if (!this.running) return;
    const expDelay = Math.min(
      MAX_RECONNECT_DELAY_MS,
      MIN_RECONNECT_DELAY_MS * Math.pow(2, this.backoffAttempt),
    );
    this.backoffAttempt = Math.min(this.backoffAttempt + 1, 6);
    const delay =
      overrideDelayMs !== undefined && Number.isFinite(overrideDelayMs) && overrideDelayMs > 0
        ? Math.min(60_000, Math.max(MIN_RECONNECT_DELAY_MS, Math.floor(overrideDelayMs)))
        : Math.floor(expDelay * (0.5 + Math.random() * 0.5));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLoop();
    }, delay);
  }

  private async connectLoop(): Promise<void> {
    if (!this.running) return;

    const serverUrl = this.options.getServerUrl()?.trim().replace(/\/+$/, '');
    const token = this.options.getAuthToken();
    if (!serverUrl || !token) {
      this.setConnected(false);
      return;
    }

    if (this.abortController) {
      this.abortController.abort();
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.connecting = true;
    const fetchImpl = this.options.fetchFn ?? globalThis.fetch;
    let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      controller.abort();
    }, CONNECT_TIMEOUT_MS);
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const resetWatchdog = () => {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      watchdogTimer = setTimeout(() => {
        controller.abort();
      }, KEEPALIVE_WATCHDOG_MS);
    };

    try {
      const response = await fetchImpl(`${serverUrl}/api/sync/events`, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
          'Last-Event-ID': String(Math.max(0, this.options.getCursor())),
        },
        signal: controller.signal,
      });

      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      this.connecting = false;

      if (!response.ok || !response.body) {
        this.setConnected(false);
        // Pause briefly on 401 so token refresh can run without bricking SSE permanently
        // if the refresh attempt fails transiently (e.g. network hiccup or 502).
        if (response.status === 401) {
          this.running = false;
          this.authPausedUntilMs = Date.now() + AUTH_RETRY_COOLDOWN_MS;
          this.options.onAuthExpired?.();
          return;
        }
        // Stop retrying on permanent auth/unsupported-endpoint rejections until restarted.
        if (PERMANENT_STOP_STATUSES.has(response.status)) {
          this.running = false;
          this.permanentlyHalted = true;
          return;
        }
        if (response.status === 429) {
          const rawRetryAfter = response.headers?.get?.('Retry-After');
          const parsedSeconds = rawRetryAfter ? Number.parseFloat(rawRetryAfter) : Number.NaN;
          const retryMs = Number.isFinite(parsedSeconds) && parsedSeconds > 0
            ? parsedSeconds * 1000
            : undefined;
          this.scheduleReconnect(retryMs);
          return;
        }
        this.scheduleReconnect();
        return;
      }

      this.backoffAttempt = 0;
      this.setConnected(true);
      resetWatchdog();
      // Catch up immediately in case a push committed just before the stream attached.
      this.options.onSeqAdvanced(this.options.getCursor() + 1);

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const MAX_SSE_BUFFER_CHARS = 64 * 1024;
      while (this.running && !controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        resetWatchdog();
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > MAX_SSE_BUFFER_CHARS) {
          buffer = '';
          break;
        }

        let boundaryIndex = buffer.search(/\r?\n\r?\n/);
        while (boundaryIndex >= 0) {
          const matchLen = buffer.startsWith('\r\n\r\n', boundaryIndex) ? 4 : 2;
          const eventBlock = buffer.slice(0, boundaryIndex);
          buffer = buffer.slice(boundaryIndex + matchLen);
          const seq = parseSyncSseEventSeq(eventBlock);
          if (seq !== null && seq > this.options.getCursor()) {
            this.options.onSeqAdvanced(seq);
          }
          boundaryIndex = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch {
      // Network disconnect or explicit abort — reconnect only if still running.
    } finally {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
      if (this.abortController === controller) {
        this.abortController = null;
        this.connecting = false;
        this.setConnected(false);
        if (this.running) {
          this.scheduleReconnect();
        }
      }
    }
  }
}
