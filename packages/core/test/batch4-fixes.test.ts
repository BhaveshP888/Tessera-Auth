import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  captureReaderContent,
  checkLinkHealth,
  isPrivateOrLocalHost,
  pullEncryptedGistBackup,
  pushEncryptedGistBackup,
  receiveHlc,
  safeHttpUrl,
  sanitizeFaviconUrl,
} from '../src/index.js';
import { BookmarkSchema } from '@tessera/schemas';

describe('Batch 4 security, SSRF, Gist, HLC & URL scheme fixes', () => {
  it('safeHttpUrl, sanitizeFaviconUrl, and BookmarkSchema allow only http/https schemes', () => {
    expect(safeHttpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHttpUrl('http://example.com/a')).toBe('http://example.com/a');
    expect(safeHttpUrl('javascript:alert(1)')).toBe('');
    expect(safeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeHttpUrl('vbscript:msgbox(1)')).toBe('');

    expect(sanitizeFaviconUrl('javascript:alert(1)', 'https://example.com')).toBe('');
    expect(sanitizeFaviconUrl('data:image/svg+xml,<svg/>', 'https://example.com')).toBe('');
    expect(sanitizeFaviconUrl('https://example.com/favicon.ico', 'https://example.com')).toBe(
      'https://example.com/favicon.ico',
    );

    const base = {
      id: 'b1',
      url: 'https://example.com',
      title: 'Example',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
    };
    expect(BookmarkSchema.safeParse(base).success).toBe(true);
    expect(BookmarkSchema.safeParse({ ...base, url: 'javascript:alert(1)' }).success).toBe(false);
    expect(BookmarkSchema.safeParse({ ...base, faviconUrl: 'data:text/html,x' }).success).toBe(false);
  });

  it('isPrivateOrLocalHost fixes fcc.gov/fdic.gov false positives and blocks IPv6/CGNAT/trailing-dot bypasses', () => {
    // Public domains starting with fc / fd MUST NOT be flagged as private!
    expect(isPrivateOrLocalHost('https://www.fcc.gov/')).toBe(false);
    expect(isPrivateOrLocalHost('https://fcc.gov/')).toBe(false);
    expect(isPrivateOrLocalHost('https://fdic.gov/')).toBe(false);
    expect(isPrivateOrLocalHost('https://fc2.com/')).toBe(false);

    // Loopback, private, CGNAT, IPv4-mapped IPv6, unspecified, and trailing dot MUST be blocked!
    expect(isPrivateOrLocalHost('http://localhost./')).toBe(true);
    expect(isPrivateOrLocalHost('http://[::]/')).toBe(true);
    expect(isPrivateOrLocalHost('http://[::ffff:127.0.0.1]/')).toBe(true);
    expect(isPrivateOrLocalHost('http://[::ffff:169.254.169.254]/')).toBe(true);
    expect(isPrivateOrLocalHost('http://100.64.0.1/')).toBe(true);
    expect(isPrivateOrLocalHost('http://[fd00::1]/')).toBe(true);
    expect(isPrivateOrLocalHost('http://service.internal/')).toBe(true);
  });

  it('captureReaderContent and checkLinkHealth refuse private/loopback URLs before fetching', async () => {
    let fetched = false;
    const mockFetch = (async () => {
      fetched = true;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const readerRes = await captureReaderContent('http://169.254.169.254/latest/meta-data/', {
      fetchFn: mockFetch,
    });
    expect(readerRes.success).toBe(false);
    expect(fetched).toBe(false);

    const healthRes = await checkLinkHealth('http://[::ffff:127.0.0.1]:8080/admin', {
      fetchFn: mockFetch,
    });
    expect(healthRes.linkHealth.status).toBe('unreachable');
    expect(fetched).toBe(false);
  });

  it('Gist backup validates gistId and refuses to forward Bearer PAT to untrusted raw_url hosts', async () => {
    const masterKey = new Uint8Array(32).fill(5);
    const badIdPush = await pushEncryptedGistBackup(
      'ghp_test',
      '../../user',
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        deviceId: 'd1',
        bookmarks: [],
        collections: [],
        tags: [],
        tombstones: {},
      },
      masterKey,
      (async () => new Response('{}', { status: 200 })) as typeof fetch,
    );
    expect(badIdPush.success).toBe(false);
    expect(badIdPush.error).toContain('Invalid GitHub Gist ID');

    let calledRawUrl = false;
    const badHostPull = await pullEncryptedGistBackup(
      'ghp_test',
      'abcdef123456',
      masterKey,
      (async (url: string) => {
        if (url.startsWith('https://api.github.com/gists/')) {
          return new Response(
            JSON.stringify({
              html_url: 'https://gist.github.com/abcdef123456',
              files: {
                'tessera-backup.json': {
                  truncated: true,
                  content: '{}',
                  raw_url: 'https://attacker.example/steal-pat',
                },
              },
            }),
            { status: 200 },
          );
        }
        calledRawUrl = true;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    );
    expect(badHostPull.success).toBe(false);
    expect(calledRawUrl).toBe(false);
  });

  it('receiveHlc clamps extreme future remote timestamps so toISOString never throws', () => {
    const nowMs = Date.parse('2026-12-27T00:00:00.000Z');
    const local = { physical: nowMs, logical: 0, deviceId: 'dev-a' };
    const poisoned = { physical: 9_999_999_999_999_999, logical: 5, deviceId: 'dev-b' };

    const merged = receiveHlc(local, poisoned, nowMs);
    expect(() => new Date(merged.physical).toISOString()).not.toThrow();
    expect(merged.physical).toBeLessThanOrEqual(nowMs + 366 * 24 * 60 * 60 * 1000);
  });

  it('stops paginated pull cleanly on stalled nextCursor instead of looping 500 times', async () => {
    let pullCount = 0;
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      syncTransport: {
        async push() {
          return { success: true, startSeq: 0, endSeq: 0, latestSeq: 0, accepted: 0, duplicates: 0 };
        },
        async pull({ sinceCursor }) {
          pullCount += 1;
          return {
            success: true,
            deltas: [
              {
                id: 'd-stalled',
                entityType: 'bookmark',
                entityId: 'b-stalled',
                deviceId: 'dev-a',
                lamportTs: 1,
                vectorClock: { 'dev-a': 1 },
                ciphertext: 'x',
                nonce: 'y',
                createdAt: '2026-12-27T00:00:00.000Z',
              },
            ],
            nextCursor: sinceCursor, // Stalled cursor!
            hasMore: true,
          };
        },
      },
    });

    const res = await engine.sync();
    expect(res.success).toBe(true);
    expect(pullCount).toBe(1);
  });
});
