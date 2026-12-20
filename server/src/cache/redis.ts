export interface ICacheStore {
  readonly isRemote: boolean;
  incrementRateLimit(key: string, windowSeconds: number): Promise<number>;
  getJson<T>(key: string): Promise<T | null>;
  setJson(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  getSyncLatestSeq(userId: string): Promise<number | null>;
  advanceSyncLatestSeq(userId: string, seq: number, ttlSeconds?: number): Promise<number | null>;
  invalidateSyncLatestSeq(userId: string): Promise<void>;
}

const DEFAULT_SEQ_CACHE_TTL_SECONDS = 6 * 60 * 60; // 6 hours

const RATE_LIMIT_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
`.trim();

const ADVANCE_SEQ_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '-1')
local incoming = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
if incoming > current then
  redis.call('SET', KEYS[1], incoming, 'EX', ttl)
  return incoming
else
  if current >= 0 then
    redis.call('EXPIRE', KEYS[1], ttl)
  end
  return current
end
`.trim();

export class MemoryCacheStore implements ICacheStore {
  public readonly isRemote = false;
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  private getValid(key: string): string | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt > 0 && Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  public async incrementRateLimit(key: string, windowSeconds: number): Promise<number> {
    const existing = this.getValid(key);
    const next = (existing ? Number(existing) : 0) + 1;
    const prevEntry = this.store.get(key);
    const expiresAt =
      existing && prevEntry && prevEntry.expiresAt > 0
        ? prevEntry.expiresAt
        : Date.now() + windowSeconds * 1000;
    this.store.set(key, { value: String(next), expiresAt });
    return next;
  }

  public async getJson<T>(key: string): Promise<T | null> {
    const raw = this.getValid(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  public async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.store.set(key, {
      value: JSON.stringify(value),
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  public async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  public async getSyncLatestSeq(userId: string): Promise<number | null> {
    const raw = this.getValid(`sync:seq:${userId}`);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  public async advanceSyncLatestSeq(
    userId: string,
    seq: number,
    ttlSeconds = DEFAULT_SEQ_CACHE_TTL_SECONDS,
  ): Promise<number | null> {
    const key = `sync:seq:${userId}`;
    const current = await this.getSyncLatestSeq(userId);
    const next = current !== null && current > seq ? current : seq;
    this.store.set(key, {
      value: String(next),
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    return next;
  }

  public async invalidateSyncLatestSeq(userId: string): Promise<void> {
    this.store.delete(`sync:seq:${userId}`);
  }
}

export class UpstashRestCacheStore implements ICacheStore {
  public readonly isRemote = true;
  private readonly restUrl: string;
  private readonly restToken: string;

  constructor(restUrl: string, restToken: string) {
    this.restUrl = restUrl.trim().replace(/\/+$/, '');
    this.restToken = restToken.trim();
  }

  private async execCommand<T = unknown>(command: Array<string | number>): Promise<T | null> {
    try {
      const res = await fetch(this.restUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.restToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { result?: T; error?: string };
      if (body.error) return null;
      return body.result ?? null;
    } catch {
      return null;
    }
  }

  public async incrementRateLimit(key: string, windowSeconds: number): Promise<number> {
    const result = await this.execCommand<number>([
      'EVAL',
      RATE_LIMIT_LUA,
      1,
      key,
      windowSeconds,
    ]);
    if (typeof result === 'number') {
      return result;
    }
    // Fail closed in production so a Redis outage cannot bypass brute-force
    // or email-bombing rate limits.
    if (process.env['NODE_ENV'] === 'production') {
      return Number.MAX_SAFE_INTEGER;
    }
    return 0;
  }

  public async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.execCommand<string>(['GET', key]);
    if (typeof raw !== 'string' || !raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  public async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.execCommand(['SET', key, JSON.stringify(value), 'EX', ttlSeconds]);
  }

  public async del(key: string): Promise<void> {
    await this.execCommand(['DEL', key]);
  }

  public async getSyncLatestSeq(userId: string): Promise<number | null> {
    const raw = await this.execCommand<string>(['GET', `sync:seq:${userId}`]);
    if (raw === null || raw === undefined) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  public async advanceSyncLatestSeq(
    userId: string,
    seq: number,
    ttlSeconds = DEFAULT_SEQ_CACHE_TTL_SECONDS,
  ): Promise<number | null> {
    const result = await this.execCommand<number>([
      'EVAL',
      ADVANCE_SEQ_LUA,
      1,
      `sync:seq:${userId}`,
      seq,
      ttlSeconds,
    ]);
    if (result === null) {
      // Fail open on timeout/error by best-effort invalidation
      await this.del(`sync:seq:${userId}`);
      return null;
    }
    return Number(result);
  }

  public async invalidateSyncLatestSeq(userId: string): Promise<void> {
    await this.del(`sync:seq:${userId}`);
  }
}

export class FailClosedCacheStore implements ICacheStore {
  public readonly isRemote = false;

  public async incrementRateLimit(): Promise<number> {
    return Number.MAX_SAFE_INTEGER;
  }

  public async getJson<T>(): Promise<T | null> {
    return null;
  }

  public async setJson(): Promise<void> {}

  public async del(): Promise<void> {}

  public async getSyncLatestSeq(): Promise<number | null> {
    return null;
  }

  public async advanceSyncLatestSeq(): Promise<number | null> {
    return null;
  }

  public async invalidateSyncLatestSeq(): Promise<void> {}
}

export function createCacheStore(): ICacheStore {
  const url = process.env['UPSTASH_REDIS_REST_URL'];
  const token = process.env['UPSTASH_REDIS_REST_TOKEN'];
  if (url && token) {
    return new UpstashRestCacheStore(url, token);
  }
  if (process.env['NODE_ENV'] === 'production') {
    return new FailClosedCacheStore();
  }
  return new MemoryCacheStore();
}
