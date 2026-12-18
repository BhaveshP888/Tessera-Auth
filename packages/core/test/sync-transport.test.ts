import { describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import {
  DEFAULT_SYNC_CLIENT_VERSION,
  RelayHttpTransport,
  parseRetryAfterMs,
} from '../src/sync/transport.js';

describe('SyncTransport Seam & RelayHttpTransport Adapter', () => {
  it('returns graceful error when server URL is not configured', async () => {
    const transport = new RelayHttpTransport('');
    const pushRes = await transport.push({
      deviceId: 'dev-1',
      clientCursor: 0,
      deltas: [],
    });
    expect(pushRes.success).toBe(true); // Empty deltas is a no-op success

    const sampleDelta: SyncDelta = {
      id: 'd-1',
      entityType: 'bookmark',
      entityId: 'b-1',
      deviceId: 'dev-1',
      lamportTs: 1,
      vectorClock: { 'dev-1': 1 },
      ciphertext: 'abc',
      nonce: 'def',
      createdAt: new Date().toISOString(),
    };

    const pushNonEmpty = await transport.push({
      deviceId: 'dev-1',
      clientCursor: 0,
      deltas: [sampleDelta],
    });
    expect(pushNonEmpty.success).toBe(false);
    expect(pushNonEmpty.error).toContain('Server URL not configured');

    const pullRes = await transport.pull({
      deviceId: 'dev-1',
      sinceCursor: 0,
      limit: 100,
    });
    expect(pullRes.success).toBe(false);
    expect(pullRes.error).toContain('Server URL not configured');
  });

  it('handles push and pull with mock fetch function', async () => {
    const storedDeltas: SyncDelta[] = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/sync/push')) {
        const body = JSON.parse(init?.body as string);
        storedDeltas.push(...body.deltas);
        return new Response(JSON.stringify({ success: true, count: body.deltas.length }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/sync/pull')) {
        return new Response(
          JSON.stringify({
            deltas: storedDeltas,
            nextCursor: storedDeltas.length,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const transport = new RelayHttpTransport('http://localhost:8787', mockFetch);

    const delta: SyncDelta = {
      id: 'delta-101',
      entityType: 'bookmark',
      entityId: 'b-101',
      deviceId: 'mock-device',
      lamportTs: 1,
      vectorClock: { 'mock-device': 1 },
      ciphertext: 'ciphertext-123',
      nonce: 'nonce-123',
      createdAt: new Date().toISOString(),
    };

    // Push
    const pushResult = await transport.push({
      deviceId: 'mock-device',
      clientCursor: 0,
      deltas: [delta],
    });
    expect(pushResult.success).toBe(true);
    expect(pushResult.pushedCount).toBe(1);

    // Pull
    const pullResult = await transport.pull({
      deviceId: 'mock-device',
      sinceCursor: 0,
      limit: 50,
    });
    expect(pullResult.success).toBe(true);
    expect(pullResult.deltas.length).toBe(1);
    expect(pullResult.deltas[0]!.id).toBe('delta-101');
    expect(pullResult.nextCursor).toBe(1);
  });

  it('sends X-Client-Version and parses sequence metadata, resetRequired, Retry-After, and 426', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    let mode: 'ok' | 'rate_limit' | 'upgrade' | 'reset' = 'ok';

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenHeaders.push((init?.headers as Record<string, string>) || {});
      const url = String(input);

      if (mode === 'rate_limit') {
        return new Response('Rate limited', {
          status: 429,
          headers: { 'Retry-After': '12' },
        });
      }
      if (mode === 'upgrade') {
        return new Response('Client upgrade required', { status: 426 });
      }
      if (url.endsWith('/api/sync/push')) {
        return new Response(
          JSON.stringify({
            startSeq: 1,
            endSeq: 1,
            latestSeq: 1,
            accepted: 1,
            duplicates: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/sync/pull')) {
        if (mode === 'reset') {
          return new Response(
            JSON.stringify({
              deltas: [],
              nextCursor: 0,
              hasMore: false,
              resetRequired: true,
              snapshotKey: 'users/u1/snapshots/500',
              snapshotSeq: 500,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ deltas: [], nextCursor: 1, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const transport = new RelayHttpTransport('http://localhost:8787', mockFetch, '2.1.0');
    const delta: SyncDelta = {
      id: 'delta-201',
      entityType: 'bookmark',
      entityId: 'b-201',
      deviceId: 'dev-1',
      lamportTs: 1,
      vectorClock: { 'dev-1': 1 },
      ciphertext: 'cipher',
      nonce: 'nonce',
      createdAt: new Date().toISOString(),
    };

    const pushOk = await transport.push({ deviceId: 'dev-1', clientCursor: 0, deltas: [delta] });
    expect(pushOk.success).toBe(true);
    expect(pushOk.startSeq).toBe(1);
    expect(pushOk.endSeq).toBe(1);
    expect(pushOk.latestSeq).toBe(1);
    expect(seenHeaders[0]!['X-Client-Version']).toBe('2.1.0');

    mode = 'rate_limit';
    const pullLimited = await transport.pull({ deviceId: 'dev-1', sinceCursor: 0, limit: 100 });
    expect(pullLimited.success).toBe(false);
    expect(pullLimited.statusCode).toBe(429);
    expect(pullLimited.retryAfterMs).toBe(12_000);

    mode = 'upgrade';
    const pushUpgrade = await transport.push({ deviceId: 'dev-1', clientCursor: 0, deltas: [delta] });
    expect(pushUpgrade.success).toBe(false);
    expect(pushUpgrade.statusCode).toBe(426);

    mode = 'reset';
    const pullReset = await transport.pull({ deviceId: 'dev-1', sinceCursor: 0, limit: 100 });
    expect(pullReset.success).toBe(true);
    expect(pullReset.resetRequired).toBe(true);
    expect(pullReset.snapshotKey).toBe('users/u1/snapshots/500');
    expect(pullReset.snapshotSeq).toBe(500);

    expect(parseRetryAfterMs('30')).toBe(30_000);
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    expect(DEFAULT_SYNC_CLIENT_VERSION).toBe('2.0.0');
  });
});
