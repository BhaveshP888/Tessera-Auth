/**
 * Notification-plane seam for realtime sync invalidations.
 *
 * The durable source of truth remains Postgres `sync_changelog` (`user_id, seq`).
 * This notifier broadcasts tiny `{ seq }` invalidation hints so connected sessions
 * pull deltas immediately without idle polling. Swap `InMemorySyncNotifier` for a
 * Redis Pub/Sub or Cloudflare Durable Objects adapter when running multiple API replicas.
 */
export interface SyncNotifier {
  publish(userId: string, latestSeq: number): void;
  subscribe(userId: string, listener: (latestSeq: number) => void): () => void;
  getActiveConnectionCount(userId: string): number;
  closeAll(): void;
}

export const MAX_SSE_CONNECTIONS_PER_USER = 20;

export class InMemorySyncNotifier implements SyncNotifier {
  private readonly listenersByUser = new Map<string, Set<(latestSeq: number) => void>>();

  public publish(userId: string, latestSeq: number): void {
    const listeners = this.listenersByUser.get(userId);
    if (!listeners || listeners.size === 0) return;

    for (const listener of listeners) {
      try {
        listener(latestSeq);
      } catch {
        // Isolate subscriber failures so other devices still receive the hint.
      }
    }
  }

  public subscribe(userId: string, listener: (latestSeq: number) => void): () => void {
    let listeners = this.listenersByUser.get(userId);
    if (!listeners) {
      listeners = new Set();
      this.listenersByUser.set(userId, listeners);
    }
    listeners.add(listener);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      const current = this.listenersByUser.get(userId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listenersByUser.delete(userId);
      }
    };
  }

  public getActiveConnectionCount(userId: string): number {
    return this.listenersByUser.get(userId)?.size ?? 0;
  }

  public closeAll(): void {
    this.listenersByUser.clear();
  }
}
